import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execFileAsync = promisify(execFile);
const REQUEST = 'dsh-kde-open-session';
const RESPONSE = 'dsh-kde-open-session-result';
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

function failure(code, message, cause) {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });
}

function abortReason(signal) {
  if (signal.reason instanceof Error) return signal.reason;
  return failure('ABORTED', 'Opening the DSH session was cancelled.');
}

function cancellable(operation, signal) {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const aborted = () => reject(abortReason(signal));
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', aborted);
    });
  });
}

function textOf(result) {
  if (typeof result?.structuredContent?.result === 'string') return result.structuredContent.result;
  return (result?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function jsonOf(result) {
  if (result?.structuredContent && !Object.hasOwn(result.structuredContent, 'result')) return result.structuredContent;
  const text = textOf(result).trim();
  const start = text.indexOf('{');
  if (start === -1) throw failure('MCP_INVALID_RESULT', 'The browser bridge returned no JSON object.');
  try { return JSON.parse(text.slice(start)); }
  catch (error) { throw failure('MCP_INVALID_RESULT', 'The browser bridge returned invalid JSON.', error); }
}

function checked(result, name) {
  const text = textOf(result);
  if (result?.isError || /^(?:Error(?:\b|:)|Failed(?:\b|:))/i.test(text.trim())) {
    throw failure('MCP_TOOL_FAILED', `${name} failed: ${text || 'unknown MCP error'}`);
  }
  return result;
}

function selectProfile(profiles, name) {
  if (!Array.isArray(profiles)) throw failure('MCP_INVALID_RESULT', 'profiles_list returned no profiles array.');
  const candidates = name ? profiles.filter(profile => profile.name === name) : profiles;
  if (candidates.length > 1) throw failure('PROFILE_AMBIGUOUS', name ? `More than one Firefox profile is named ${name}.` : 'More than one Firefox profile is connected; configure profileName.');
  if (!candidates.length) return null;
  const profile = candidates[0];
  if (!Number.isInteger(profile.profile_id) || !Array.isArray(profile.windows)) throw failure('MCP_INVALID_RESULT', 'The selected Firefox profile has no usable windows.');
  if (profile.error) throw failure('PROFILE_UNAVAILABLE', 'The selected Firefox profile could not be inspected.');
  return profile;
}

function localTabs(profile, base) {
  const port = base.port || (base.protocol === 'https:' ? '443' : '80');
  const pagePath = base.pathname.replace(/\/+$/u, '') || '/';
  const result = [];
  for (const window of profile.windows) {
    if (window.incognito || !Number.isInteger(window.id)) continue;
    for (const tab of window.tabs ?? []) {
      if (tab.incognito || tab.cookieStoreId === 'firefox-private' || !Number.isInteger(tab.id)) continue;
      let url;
      try { url = new URL(tab.url); } catch { continue; }
      const tabPort = url.port || (url.protocol === 'https:' ? '443' : '80');
      const tabPath = url.pathname.replace(/\/+$/u, '') || '/';
      if (!LOOPBACK.has(url.hostname) || url.protocol !== base.protocol || tabPort !== port || tabPath !== pagePath || url.username || url.password) continue;
      result.push({ ...tab, windowId: window.id, windowState: window.state });
    }
  }
  return result.sort((a, b) => a.windowId - b.windowId || (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER) || a.id - b.id);
}

async function defaultConnect({ mcpUrl, signal, timeoutMs }) {
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const client = new Client({ name: 'dsh-kde-notification-links', version: '2026.11.28' }, { capabilities: {}, versionNegotiation: { mode: 'auto' } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl)), { signal, timeout: timeoutMs });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

async function defaultRunCommand(command, args, { signal, timeoutMs, env } = {}) {
  try {
    const result = await execFileAsync(command, args, { signal, timeout: timeoutMs, env, maxBuffer: 64 * 1024 });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (typeof error.code !== 'number') throw error;
    return { exitCode: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

function bridgeScript(sessionId, requestId, waitMs, overallExpiresAt, navigationToken) {
  const expiresAt = Math.min(overallExpiresAt, Date.now() + waitMs - 150);
  const request = JSON.stringify({ type: REQUEST, requestId, sessionId, expiresAt, ...(navigationToken ? { navigationToken } : {}) });
  return [
    '(async () => {',
    `const request = ${request};`,
    `if (Date.now() >= request.expiresAt) return JSON.stringify({ type: ${JSON.stringify(RESPONSE)}, requestId: request.requestId, sessionId: request.sessionId, ok: false, error: { code: "ACTIVATION_EXPIRED", message: "This notification activation has expired." } });`,
    'return JSON.stringify(await new Promise(resolve => {',
    'let timer;',
    'const finish = value => { clearTimeout(timer); window.removeEventListener("message", receive); resolve(value); };',
    `const receive = event => { if (event.source !== window || event.origin !== location.origin) return; const value = event.data; if (value?.type === ${JSON.stringify(RESPONSE)} && value.requestId === request.requestId) finish(value); };`,
    'window.addEventListener("message", receive);',
    `timer = setTimeout(() => finish({ type: ${JSON.stringify(RESPONSE)}, requestId: request.requestId, sessionId: request.sessionId, ok: false, error: { code: "BRIDGE_MISSING", message: "No DSH session navigation listener replied." } }), ${waitMs});`,
    'window.postMessage(request, location.origin);',
    '}));',
    '})()',
  ].join('\n');
}

/**
 * A persistent Host-side opener. It never invokes the Agent or answers questions.
 * Calls are serialized; every click rediscovers profile/tab IDs through a fresh MCP
 * connection. The connect/runCommand seams are also the test adapters. Success
 * confirms the requested browser operations, not a compositor focus guarantee.
 * createAcknowledgement, when provided, synchronously returns a Host-owned
 * { token, wait(signal), dispose() } handle for this click only. Its second argument
 * is { expiresAt }, an absolute deadline with 250ms transport-cleanup headroom.
 * navigationConfirmed requires a matching Client ACK. With createAcknowledgement,
 * created/URL-navigated pages must confirm through the Host rendezvous before success.
 */
export function createBrowserOpener({
  mcpUrl = 'http://127.0.0.1:3000/mcp',
  baseUrl = 'http://127.0.0.1:3080/',
  profileName = '',
  defaultBrowserDesktop = '',
  timeoutMs = 15000,
  connect = defaultConnect,
  runCommand = defaultRunCommand,
  createAcknowledgement,
  activateWindow,
  logger = {},
} = {}) {
  const base = new URL(baseUrl);
  const endpoint = new URL(mcpUrl);
  if (!LOOPBACK.has(base.hostname) || !['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw failure('INVALID_BASE_URL', 'baseUrl must be a credential-free local DSH HTTP(S) URL.');
  if (!LOOPBACK.has(endpoint.hostname) || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw failure('INVALID_MCP_URL', 'mcpUrl must be a credential-free loopback MCP endpoint.');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 20) throw failure('INVALID_TIMEOUT', 'timeoutMs must be at least 20 milliseconds.');
  const lifetime = new AbortController();
  let queue = Promise.resolve();
  let disposed = false;

  async function perform(sessionId, options) {
    if (disposed) throw failure('DISPOSED', 'The browser opener has been disposed.');
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(failure('TIMEOUT', 'Opening the DSH session timed out.')), timeoutMs);
    const signal = AbortSignal.any([lifetime.signal, deadline.signal, ...(options.signal ? [options.signal] : [])]);
    const started = Date.now();
    const expiresAt = started + timeoutMs - 250;
    const remaining = () => Math.max(1, timeoutMs - (Date.now() - started));
    let client;
    let acknowledgement;
    let launchedBrowser = false;
    const command = (name, args, env) => cancellable(() => runCommand(name, args, { signal, timeoutMs: remaining(), env }), signal);
    async function call(name, args, budget = remaining()) {
      const callSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(remaining(), budget)))]);
      try {
        return checked(await cancellable(() => client.callTool({ name, arguments: args }, { signal: callSignal, timeout: Math.min(remaining(), budget) }), callSignal), name);
      } catch (error) {
        if (signal.aborted) throw abortReason(signal);
        if (callSignal.aborted) throw failure('TIMEOUT', `${name} timed out.`, error);
        throw error;
      }
    }
    async function discover() {
      const value = jsonOf(await call('profiles_list', { populate: true }));
      if (!Array.isArray(value.profiles)) throw failure('MCP_INVALID_RESULT', 'profiles_list returned no profiles array.');
      return { profiles: value.profiles, selected: selectProfile(value.profiles, profileName) };
    }
    try {
      signal.throwIfAborted();
      acknowledgement = createAcknowledgement?.(sessionId, { expiresAt });
      if (createAcknowledgement && (!acknowledgement || typeof acknowledgement.token !== 'string' || !acknowledgement.token || acknowledgement.token.length > 256 || /[\u0000-\u0020\u007f]/u.test(acknowledgement.token) || typeof acknowledgement.wait !== 'function' || typeof acknowledgement.dispose !== 'function')) {
        throw failure('INVALID_ACKNOWLEDGEMENT', 'The Host navigation acknowledgement handle is invalid.');
      }
      if (acknowledgement?.expiresAt !== undefined && acknowledgement.expiresAt !== expiresAt) throw failure('INVALID_ACKNOWLEDGEMENT', 'The Host navigation acknowledgement changed its absolute deadline.');
      const target = new URL(base);
      target.searchParams.set('dsh-kde-session', sessionId);
      target.searchParams.set('dsh-kde-expires', String(expiresAt));
      if (acknowledgement) target.searchParams.set('dsh-kde-activation', acknowledgement.token);
      else target.searchParams.delete('dsh-kde-activation');
      client = await cancellable(() => connect({ mcpUrl: endpoint.href, signal, timeoutMs: remaining() }), signal);
      let discovered = await discover();
      if (!discovered.selected && discovered.profiles.length) throw failure('PROFILE_NOT_FOUND', `The configured Firefox profile ${profileName || '(unspecified)'} is not connected.`);
      if (defaultBrowserDesktop) {
        const browser = await command('xdg-settings', ['get', 'default-web-browser']);
        if (browser.exitCode !== 0 || browser.stdout.trim() !== defaultBrowserDesktop) throw failure('DEFAULT_BROWSER_CHANGED', 'The default browser no longer matches the configured Firefox desktop application.');
      }
      if (!discovered.selected) {
        if (!defaultBrowserDesktop) throw failure('BROWSER_UNAVAILABLE', 'No Firefox profile is connected and no verified default browser is configured.');
        const processCheck = await command('pgrep', ['-u', String(process.getuid?.() ?? ''), '-f', '(^|/)(firefox|firefox-bin)([[:space:]]|$)']);
        if (processCheck.exitCode === 0) throw failure('BROWSER_BRIDGE_UNAVAILABLE', 'Firefox is running but its FoxMCP extension is not connected; no extra tab was opened.');
        if (processCheck.exitCode !== 1) throw failure('BROWSER_PROCESS_UNVERIFIED', 'Could not establish that Firefox is stopped; no browser was launched.');
        const env = { ...process.env, ...(options.activationToken ? { XDG_ACTIVATION_TOKEN: options.activationToken } : {}) };
        const launched = await command('xdg-open', [target.href], env);
        if (launched.exitCode !== 0) throw failure('BROWSER_LAUNCH_FAILED', 'The configured default Firefox browser could not be launched.');
        launchedBrowser = true;
        do {
          await delay(Math.min(150, remaining()), undefined, { signal });
          discovered = await discover();
        } while (!discovered.selected);
      }
      let profile = discovered.selected;
      let tab = localTabs(profile, base)[0];
      let mode = 'bridge';
      const reused = Boolean(tab) && !launchedBrowser;
      if (!tab) {
        const previousTabIds = new Set(profile.windows.flatMap(window => (window.tabs ?? []).map(tab => tab.id)));
        const window = [...profile.windows].filter(window => !window.incognito && Number.isInteger(window.id)).sort((a, b) => a.id - b.id)[0];
        if (!window) throw failure('NO_NORMAL_WINDOW', 'No non-private Firefox window is available.');
        await call('tabs_create', { profile_id: profile.profile_id, url: target.href, active: true, window_id: window.id });
        const afterCreate = await discover();
        if (!afterCreate.selected) throw failure('PROFILE_UNAVAILABLE', 'The Firefox profile disconnected while creating the DSH tab.');
        profile = afterCreate.selected;
        const candidates = localTabs(profile, base);
        tab = candidates.find(tab => tab.url === target.href);
        // A ready Client may consume the activation query before rediscovery.
        // Only the Host ACK seam can confirm navigation after that race.
        if (!tab && acknowledgement) tab = candidates.find(tab => !previousTabIds.has(tab.id));
        if (!tab) throw failure('TAB_CREATE_UNCONFIRMED', 'Firefox did not confirm a DSH tab at the requested session URL.');
        mode = 'created';
      }
      if (tab.windowState === 'minimized') await call('update_window', { profile_id: profile.profile_id, window_id: tab.windowId, state: 'normal' });
      await call('tabs_switch', { profile_id: profile.profile_id, tab_id: tab.id });
      await call('focus_window', { profile_id: profile.profile_id, window_id: tab.windowId });
      if (mode !== 'created') {
        const requestId = randomUUID();
        const scriptBudget = Math.max(1, Math.min(2200, Math.floor(remaining() / 2)));
        let answer;
        try {
          answer = jsonOf(await call('content_execute_script', { profile_id: profile.profile_id, tab_id: tab.id, code: bridgeScript(sessionId, requestId, Math.max(1, scriptBudget - 300), expiresAt, acknowledgement?.token) }, scriptBudget));
        } catch (error) {
          signal.throwIfAborted();
          logger.debug?.('DSH session bridge unavailable; navigating the same tab.', error?.message);
        }
        if (answer && answer.type === RESPONSE && answer.requestId === requestId && answer.sessionId === sessionId && answer.ok === true) {
          mode = 'bridge';
        } else {
          if (answer && answer.type === RESPONSE && answer.requestId === requestId && answer.error?.code !== 'BRIDGE_MISSING') {
            throw failure('BRIDGE_REJECTED', answer.error?.message || answer.error || 'DSH refused to open this session.');
          }
          const navigation = new URL(tab.url);
          navigation.searchParams.set('dsh-kde-session', sessionId);
          navigation.searchParams.set('dsh-kde-expires', String(expiresAt));
          if (acknowledgement) navigation.searchParams.set('dsh-kde-activation', acknowledgement.token);
          else navigation.searchParams.delete('dsh-kde-activation');
          await call('navigation_go_to_url', { profile_id: profile.profile_id, tab_id: tab.id, url: navigation.href });
          mode = 'navigation';
        }
      }
      let navigationConfirmed = mode === 'bridge';
      if (!navigationConfirmed && acknowledgement) {
        const waitMs = expiresAt - Date.now();
        if (waitMs <= 0) throw failure('TIMEOUT', 'The DSH navigation acknowledgement deadline has expired.');
        const confirmation = new AbortController();
        const confirmationTimer = setTimeout(() => confirmation.abort(failure('TIMEOUT', 'The DSH navigation acknowledgement deadline has expired.')), waitMs);
        const confirmationSignal = AbortSignal.any([signal, confirmation.signal]);
        try {
          const confirmed = await cancellable(() => acknowledgement.wait(confirmationSignal), confirmationSignal);
          if (confirmed?.ok !== true || confirmed.sessionId !== sessionId || confirmed.selectedSessionId !== sessionId || confirmed.activePanelId !== null) {
            throw failure('NAVIGATION_REJECTED', confirmed?.error?.message || confirmed?.error || 'The DSH page did not confirm that the requested session is selected.');
          }
          navigationConfirmed = true;
        } finally {
          clearTimeout(confirmationTimer);
        }
      }
      let focus;
      if (activateWindow) {
        try {
          const refreshed = (await discover()).selected;
          const targetWindow = refreshed?.profile_id === profile.profile_id && refreshed.windows.find(window => window.id === tab.windowId && !window.incognito);
          const targetTab = targetWindow && localTabs(refreshed, base).find(candidate => candidate.id === tab.id && candidate.windowId === tab.windowId && candidate.active === true);
          if (!targetWindow || !targetTab) throw failure('WINDOW_TARGET_CHANGED', 'The intended DSH tab/window changed before native activation.');
          const requested = await cancellable(() => activateWindow({ title: targetWindow.title ?? '', tabTitle: targetTab.title ?? '',
            bounds: {left:targetWindow.left,top:targetWindow.top,width:targetWindow.width,height:targetWindow.height},
            activationToken: options.activationToken, signal, timeoutMs: remaining() }), signal);
          if (requested?.activationRequested !== true) throw failure('WINDOW_ACTIVATION_FAILED', 'The compositor did not accept the window activation request.');
          const observeUntil = Math.min(started + timeoutMs, Date.now() + 900);
          let observed = false;
          do {
            const current = (await discover()).selected;
            const window = current?.profile_id === profile.profile_id && current.windows.find(window => window.id === tab.windowId);
            observed = window?.focused === true && window.tabs?.some(candidate => candidate.id === tab.id && candidate.active === true) === true;
            if (observed) break;
            if (Date.now() >= observeUntil) break;
            await delay(Math.min(75, remaining()), undefined, {signal});
          } while (Date.now() < observeUntil);
          if (!observed) throw failure('WINDOW_FOCUS_UNCONFIRMED', 'The session is selected, but Firefox did not confirm foreground focus.');
          focus = {focusConfirmed:true,focusMethod:requested.method};
        } catch (error) {
          const cause = signal.aborted ? abortReason(signal) : error;
          throw Object.assign(failure(cause?.code === 'WINDOW_FOCUS_UNCONFIRMED' ? cause.code : 'WINDOW_ACTIVATION_FAILED',
            cause?.message ?? 'Native window activation failed.', cause), {navigationConfirmed});
        }
      }
      return { sessionId, profileId: profile.profile_id, tabId: tab.id, windowId: tab.windowId, reused, mode, launchedBrowser, navigationConfirmed, ...focus };
    } catch (error) {
      if (signal.aborted) {
        const reason = abortReason(signal);
        throw error?.navigationConfirmed === true
          ? Object.assign(failure(reason.code, reason.message, reason), {navigationConfirmed:true})
          : reason;
      }
      throw error?.code ? error : failure('BROWSER_OPEN_FAILED', error?.message || 'Opening the DSH session failed.', error);
    } finally {
      clearTimeout(timer);
      if (acknowledgement) {
        try { await acknowledgement.dispose(); }
        catch (error) { logger.warn?.('DSH navigation acknowledgement cleanup failed.', error?.message); }
      }
      if (client) {
        let cleanupTimer;
        try {
          await Promise.race([Promise.resolve().then(() => client.close()), new Promise((_, reject) => { cleanupTimer = setTimeout(() => reject(failure('MCP_CLOSE_TIMEOUT', 'The MCP client did not close promptly.')), 1000); })]);
        } catch (error) { logger.warn?.('DSH browser MCP cleanup failed.', error?.message); }
        finally { clearTimeout(cleanupTimer); }
      }
    }
  }

  return {
    openSession(sessionId, options = {}) {
      if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256 || /[\u0000-\u0020\u007f]/u.test(sessionId)) return Promise.reject(failure('INVALID_SESSION_ID', 'A DSH session ID must contain 1–256 characters without spaces or controls.'));
      if (disposed) return Promise.reject(failure('DISPOSED', 'The browser opener has been disposed.'));
      const pending = queue.then(() => perform(sessionId, options));
      queue = pending.catch(() => {});
      return pending;
    },
    async dispose() {
      disposed = true;
      lifetime.abort(failure('DISPOSED', 'The browser opener has been disposed.'));
      await queue;
    },
  };
}
