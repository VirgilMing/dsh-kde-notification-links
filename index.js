import { fileURLToPath } from 'node:url';
import { NativeNotifications } from './native-notifications.js';
import { createBrowserOpener } from './browser-opener.js';
import { NavigationAcknowledgements } from './acknowledgements.js';
import { createKWinActivator } from './kwin-activation.js';
import { isAbsolute } from 'node:path';
import z from '@deepseek-ai/schemastery';

export const name = 'dsh-kde-notification-links';
export const inject = ['notify', 'webServer'];
/** Ordinary, validated configuration. Editing it uses the Loader's normal remount lifecycle. */
export const Config = z.object({
  mcpUrl: z.string().default('http://127.0.0.1:3000/mcp'),
  baseUrl: z.string().default('http://127.0.0.1:3080/'),
  profileName: z.string().default(''),
  defaultBrowserDesktop: z.string().default(''),
  browserExecutable: z.string().default(''),
  maxPending: z.number().step(1).min(1).max(64).default(24),
  timeoutMs: z.number().step(1).min(1000).max(60000).default(12000),
  sound: z.boolean().default(true),
});
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
function localUrl(value, label) {
  if (typeof value !== 'string') throw new Error(label + ' must be an HTTP(S) URL string.');
  const url = new URL(value);
  if (!LOCAL_HOSTS.has(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(label + ' must be an unauthenticated loopback HTTP(S) URL.');
  }
  return url.href;
}
export function readConfig(config = {}) {
  const desktop = config.defaultBrowserDesktop ?? '';
  const profile = config.profileName ?? '';
  const browserExecutable = config.browserExecutable ?? '';
  if (typeof browserExecutable !== 'string' || (browserExecutable && !isAbsolute(browserExecutable)) || browserExecutable.length > 4096 || /[\x00-\x1f\x7f]/.test(browserExecutable)) throw new Error('Invalid absolute default browser executable path.');
  if (typeof desktop !== 'string' || (desktop && !/^[A-Za-z0-9_.-]+\.desktop$/.test(desktop))) throw new Error('Invalid default browser desktop identifier.');
  if (typeof profile !== 'string' || profile.length > 256 || /[\x00-\x1f\x7f]/.test(profile)) throw new Error('Invalid browser profile name.');
  const maxPending = config.maxPending ?? 24;
  if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > 64) throw new Error('maxPending must be an integer from 1 to 64.');
  const timeoutMs = config.timeoutMs ?? 12000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) throw new Error('timeoutMs must be an integer from 1000 to 60000.');
  const sound = config.sound ?? true;
  if (typeof sound !== 'boolean') throw new Error('sound must be a boolean.');
  return { mcpUrl: localUrl(config.mcpUrl ?? 'http://127.0.0.1:3000/mcp', 'mcpUrl'),
    baseUrl: localUrl(config.baseUrl ?? 'http://127.0.0.1:3080/', 'baseUrl'),
    profileName: profile, defaultBrowserDesktop: desktop, browserExecutable, maxPending, timeoutMs, sound };
}

function missingActivationSettings(config) {
  return ['defaultBrowserDesktop', 'browserExecutable'].filter(field => !config[field]);
}

/** Handles only an explicit native click; configuration failure precedes every browser operation. */
export function createActivationHandler({config, opener, sendFailure, signal, logger = {}}) {
  return async ({sessionId, activationToken}) => {
    if (signal.aborted) return;
    try {
      const missing = missingActivationSettings(config);
      if (missing.length) throw Object.assign(new Error('CONFIG_REQUIRED: Configure ' + missing.join(', ') + ' in DSH plugin configuration before opening a notification. No browser tab was touched.'), {code:'CONFIG_REQUIRED'});
      const result = await opener.openSession(sessionId, {activationToken, signal});
      logger.info?.(result.navigationConfirmed ? 'KDE notification selected its DSH session' : 'KDE notification submitted browser navigation; page confirmation is pending',
        {sessionId, reused:result.reused, mode:result.mode, focusConfirmed:result.focusConfirmed, focusMethod:result.focusMethod});
      return {ok:true, ...result};
    } catch (error) {
      if (signal.aborted) return;
      logger.error?.('Cannot open DSH notification target:', error);
      const targetFailure = error?.code === 'NAVIGATION_REJECTED' || error?.code === 'BRIDGE_REJECTED';
      const hint = error?.code === 'CONFIG_REQUIRED' ? '请先配置 defaultBrowserDesktop 与 browserExecutable；未操作任何浏览器标签页。'
        : error?.navigationConfirmed ? '目标会话已切换，但窗口置前失败或未获系统确认；未更改全局防抢焦点设置。'
        : targetFailure ? '目标会话可能已删除、归档、不可访问或请求已过期。'
        : error?.code === 'TIMEOUT' ? '未在截止时间内确认会话跳转；可能已经激活了本机页面，但没有自动回答或授权。'
        : '请检查默认 Firefox 和本机 FoxMCP 连接；未自动回答或授权。';
      await sendFailure({title:error?.navigationConfirmed ? 'DeepSeek Harness · 窗口置前失败' : 'DeepSeek Harness · 无法打开会话',
        message:hint + '\n' + String(error?.message ?? error)});
      return {ok:false, error:{code:error?.code ?? 'ACTIVATION_FAILED', message:String(error?.message ?? error)}};
    }
  };
}

/** Reuses upstream notification semantics; this bundle owns only Linux delivery and activation. */
export function apply(ctx, rawConfig) {
  if (process.platform !== 'linux') throw new Error('KDE notification links require Linux.');
  const config = readConfig(rawConfig);
  const logger = { info: (...a) => ctx.logger.info(...a), warn: (...a) => ctx.logger.warn(...a), error: (...a) => ctx.logger.error(...a) };
  const abort = new AbortController();
  const acknowledgements = new NavigationAcknowledgements({ timeoutMs: config.timeoutMs + 2000 });
  let compositorActivator;
  const activateWindow = request => {
    compositorActivator ??= createKWinActivator({browserExecutable:config.browserExecutable,logger});
    return compositorActivator(request);
  };
  const opener = createBrowserOpener({ ...config, logger, activateWindow, createAcknowledgement: (sessionId, options) => acknowledgements.create(sessionId, options) });
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/dsh-kde-notification-links/ack', auth: 'required',
    resource: request => acknowledgements.receive(request) }), 'kde-notification-links: authenticated navigation receipts');
  let warnedDuplicate = false;
  const onActivate = createActivationHandler({config, opener, signal:abort.signal, logger, sendFailure:event => notifications.send(event)});
  const notifications = new NativeNotifications({ ...config, logger,
    iconPath: fileURLToPath(new URL('./icon.svg', import.meta.url)),
    onActivate,
  });
  ctx.on('notify/send', event => {
    // An old separately persisted upstream setting may override the bundle layer.
    // Never emit a second notification in that case: keep the existing channel intact.
    if (ctx.notify.getConfig().channels?.system?.enabled) {
      if (!warnedDuplicate) logger.warn('KDE links skipped: upstream system notification channel is enabled. Disable that channel to avoid duplicates.');
      warnedDuplicate = true; return;
    }
    if (!event || typeof event.title !== 'string' || typeof event.message !== 'string') return;
    void notifications.send({ title: event.title, message: event.message, sessionId: event.metadata?.sessionId }).catch(error => {
      if (!abort.signal.aborted) logger.error('KDE notification delivery failed:', error);
    });
  });
  ctx.effect(() => async () => {
    abort.abort(new Error('KDE notification links unloaded.'));
    acknowledgements.dispose();
    await opener.dispose();
    await notifications.dispose();
  }, 'kde-notification-links: owned native helpers and browser requests');
  const missing = missingActivationSettings(config);
  if (missing.length) logger.warn('CONFIG_REQUIRED: KDE notification links await connection configuration: ' + missing.join(', ') + '. No startup notification or browser operation was performed.');
  logger.info('KDE notification links ready; existing local DSH tabs are preferred over creating tabs.');
}
