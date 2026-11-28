import { execFile } from 'node:child_process';
import { readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const ACTIVATE_ID = /^0_(\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\})$/iu;
const ownObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message, cause) => Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });
const caption = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const normalized = value => typeof value === 'string' && path.isAbsolute(value) && !/[\x00-\x1f\x7f]/u.test(value) && !value.endsWith(' (deleted)') ? path.normalize(value) : null;
function abortFailure(signal) {
  if (signal.reason?.code === 'TIMEOUT') return signal.reason;
  return fail('ABORTED', 'KWin activation was cancelled.', signal.reason);
}
function cancellable(operation, signal) {
  if (signal.aborted) return Promise.reject(abortFailure(signal));
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortFailure(signal)); signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); }).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
async function defaultRunCommand(command, args, { signal, timeoutMs, env } = {}) {
  try {
    // WindowsRunner Match includes icon-data; the usual 64 KiB command buffer is too small.
    const r = await execFileAsync(command, args, { signal, timeout: timeoutMs, env, maxBuffer: 16 * 1024 * 1024 });
    return { exitCode: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (error) {
    if (typeof error.code !== 'number') throw error;
    return { exitCode: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}
function jsonResult(result, operation) {
  if (result?.exitCode !== 0 || typeof result.stdout !== 'string') throw fail('KWIN_COMMAND_FAILED', operation + ' failed.');
  try { return JSON.parse(result.stdout); } catch (error) { throw fail('KWIN_INVALID_RESULT', operation + ' returned invalid JSON.', error); }
}
function matchIds(value) {
  if (!/^a\(sss[ui]da\{sv\}\)$/u.test(value?.type ?? '') || !Array.isArray(value.data) || value.data.length !== 1 || !Array.isArray(value.data[0])) {
    throw fail('KWIN_INVALID_RESULT', 'Unexpected KWin window match result.');
  }
  const ids = new Map();
  for (const row of value.data[0]) {
    if (!Array.isArray(row)) throw fail('KWIN_INVALID_RESULT', 'Unexpected KWin window match row.');
    const parsed = typeof row[0] === 'string' && row[0].match(ACTIVATE_ID);
    if (parsed) ids.set(parsed[1].toLowerCase(), { matchId: row[0], uuid: parsed[1].toLowerCase() });
  }
  if (ids.size > 64) throw fail('KWIN_WINDOW_AMBIGUOUS', 'Too many Firefox window candidates to identify safely.');
  return [...ids.values()];
}
function windowInfo(value) {
  if (value?.type !== 'a{sv}' || !Array.isArray(value.data) || value.data.length !== 1 || !ownObject(value.data[0])) {
    throw fail('KWIN_INVALID_RESULT', 'Unexpected KWin window information result.');
  }
  return Object.fromEntries(Object.entries(value.data[0]).map(([key, variant]) => [key, ownObject(variant) ? variant.data : undefined]));
}
function normalFirefox(info, uuid) {
  return typeof info.uuid === 'string' && info.uuid.toLowerCase() === uuid && info.localhost === true
    && Number.isSafeInteger(info.pid) && info.pid > 0 && info.type === 0 && !info.hasTransientParent
    && !info.skipTaskbar && typeof info.resourceClass === 'string' && /^firefox(?:[-_.a-z0-9]*)$/iu.test(info.resourceClass)
    && typeof info.caption === 'string' && ['x','y','width','height'].every(key => typeof info[key] === 'number' && Number.isFinite(info[key]))
    && info.width > 0 && info.height > 0;
}
function geometryMatches(info, bounds) {
  return Math.abs(info.x - bounds.left) <= 2 && Math.abs(info.y - bounds.top) <= 2
    && Math.abs(info.width - bounds.width) <= 2 && Math.abs(info.height - bounds.height) <= 2;
}
function captionMatches(info, title, tabTitle) {
  const actual = caption(info.caption); const full = caption(title); const tab = caption(tabTitle);
  if (full && actual === full) return true;
  if (tab && actual === tab) return true;
  return Boolean(tab && [' — Mozilla Firefox', ' - Mozilla Firefox', ' — Mozilla Firefox Developer Edition', ' - Mozilla Firefox Developer Edition']
    .some(suffix => actual === tab + suffix));
}

/** Compositor-side activation for an already selected FoxMCP window, never tab selection. */
export function createKWinActivator({ browserExecutable, runCommand = defaultRunCommand, readExecutable = pid => readlink('/proc/' + pid + '/exe'), logger = {} } = {}) {
  const configured = normalized(browserExecutable);
  if (!configured) throw fail('KWIN_INVALID_INPUT', 'An absolute default Firefox executable path is required.');
  return async function activate({ title = '', tabTitle = '', bounds, activationToken, signal: callerSignal, timeoutMs = 8000 } = {}) {
    if (!bounds || !['left','top','width','height'].every(key => typeof bounds[key] === 'number' && Number.isFinite(bounds[key])) || bounds.width <= 0 || bounds.height <= 0
      || typeof title !== 'string' || typeof tabTitle !== 'string' || title.length > 8192 || tabTitle.length > 8192
      || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60000) throw fail('KWIN_INVALID_INPUT', 'Invalid target window facts or activation deadline.');
    // KRunner's compositor-side Run method has no activation-token parameter.
    // Do not claim that setting an environment variable would forward it.
    void activationToken;
    const bus = process.env.DBUS_SESSION_BUS_ADDRESS;
    if (!bus) throw fail('KWIN_BUS_UNAVAILABLE', 'The desktop session D-Bus address is unavailable.');
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(fail('TIMEOUT', 'KWin activation timed out.')), timeoutMs);
    const signal = AbortSignal.any([deadline.signal, ...(callerSignal ? [callerSignal] : [])]);
    const start = Date.now(); const remaining = () => Math.max(1, timeoutMs - (Date.now() - start));
    const assertActive = () => {
      if (Date.now() - start >= timeoutMs && !deadline.signal.aborted) deadline.abort(fail('TIMEOUT', 'KWin activation timed out.'));
      signal.throwIfAborted();
    };
    const prefix = ['--json=short', '--address=' + bus, 'call', 'org.kde.KWin'];
    const command = async (object, method, signature, values) => {
      assertActive();
      const r = await cancellable(() => runCommand('busctl', [...prefix, object, method.split('.').slice(0,-1).join('.'), method.split('.').at(-1), signature, ...values],
        { signal, timeoutMs: remaining() }), signal);
      if (r?.exitCode !== 0) throw fail('KWIN_COMMAND_FAILED', method + ' failed.');
      return r;
    };
    const infoFor = async uuid => windowInfo(jsonResult(await command('/KWin', 'org.kde.KWin.getWindowInfo', 's', [uuid]), 'getWindowInfo'));
    try {
      signal.throwIfAborted();
      const expected = new Set([configured]);
      try { expected.add(path.normalize(await cancellable(() => realpath(configured), signal))); } catch (error) { if (signal.aborted) throw error; }
      // Constant query avoids feeding page-controlled KRunner action syntax to Match.
      const ids = matchIds(jsonResult(await command('/WindowsRunner', 'org.kde.krunner1.Match', 's', ['Firefox']), 'WindowsRunner.Match'));
      const owned = [];
      for (const candidate of ids) {
        const info = await infoFor(candidate.uuid);
        if (!normalFirefox(info, candidate.uuid)) continue;
        let executable;
        try { executable = normalized(await cancellable(() => readExecutable(info.pid), signal)); }
        catch (error) { if (signal.aborted) throw error; logger.debug?.('Could not verify a Firefox window process.', error?.code); continue; }
        if (!executable || !expected.has(executable)) continue;
        owned.push({ ...candidate, info, geometry: geometryMatches(info,bounds), caption: captionMatches(info,title,tabTitle) });
      }
      let target;
      if (owned.length === 1 && (owned[0].geometry || owned[0].caption)) target = owned[0];
      else if (owned.length > 1) {
        const exact = owned.filter(candidate => candidate.geometry && candidate.caption);
        if (exact.length !== 1) throw fail('KWIN_WINDOW_AMBIGUOUS', 'Firefox window identity is ambiguous; no window was activated.');
        target = exact[0];
      }
      if (!target) throw fail('KWIN_WINDOW_NOT_FOUND', 'The selected default Firefox window could not be identified safely.');
      // Re-read the UUID and process immediately before the only mutating call.
      const current = await infoFor(target.uuid);
      if (!normalFirefox(current,target.uuid) || current.pid !== target.info.pid) throw fail('KWIN_TARGET_CHANGED', 'The Firefox window changed before activation.');
      let executable; try { executable = normalized(await cancellable(() => readExecutable(current.pid), signal)); }
      catch (error) { if(signal.aborted)throw error; throw fail('KWIN_TARGET_CHANGED','The Firefox process disappeared before activation.',error); }
      if (!executable || !expected.has(executable)) throw fail('KWIN_TARGET_CHANGED', 'The window no longer belongs to the configured default Firefox executable.');
      assertActive();
      await command('/WindowsRunner', 'org.kde.krunner1.Run', 'ss', [target.matchId, '']);
      logger.debug?.('Requested compositor-side Firefox window activation.', { uuid: target.uuid, pid: current.pid });
      return { method: 'kwin-runner', windowUuid: target.uuid, pid: current.pid, activationRequested: true };
    } catch (error) {
      if (signal.aborted) throw abortFailure(signal);
      throw typeof error?.code === 'string' && error.code.startsWith('KWIN_') ? error : fail('KWIN_ACTIVATION_FAILED', 'KWin activation could not be requested.', error);
    } finally { clearTimeout(timer); }
  };
}
