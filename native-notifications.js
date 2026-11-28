import { spawn as nodeSpawn, execFile as nodeExecFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFile = promisify(nodeExecFile);
const noopLogger = { info() {}, warn() {}, error() {} };

export function notificationText(value, limit) {
  return String(value ?? '').replaceAll('\0', '').slice(0, limit);
}
function escapeMarkup(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
async function closeNotification(id) {
  await execFile('gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications',
    '--object-path', '/org/freedesktop/Notifications', '--method',
    'org.freedesktop.Notifications.CloseNotification', String(id)], { timeout: 1500 });
}

/** Owns bounded native notification processes; delivery never waits for a click. */
export class NativeNotifications {
  constructor({ onActivate, iconPath, sound = true, spawn = nodeSpawn, closeNative = closeNotification,
    logger = noopLogger, maxPending = 24, startupTimeoutMs = 5000, maxLifetimeMs = 4 * 60 * 60 * 1000 } = {}) {
    if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > 64) throw new RangeError('Invalid native notification capacity.');
    if (!Number.isFinite(startupTimeoutMs) || startupTimeoutMs <= 0 || !Number.isFinite(maxLifetimeMs) || maxLifetimeMs <= 0) {
      throw new RangeError('Native notification deadlines must be positive.');
    }
    this.onActivate = onActivate ?? (() => {});
    this.iconPath = iconPath; this.sound = sound; this.spawn = spawn; this.closeNative = closeNative;
    this.logger = logger; this.maxPending = maxPending; this.startupTimeoutMs = startupTimeoutMs;
    this.maxLifetimeMs = maxLifetimeMs; this.records = new Map(); this.bySession = new Map();
    this.activations = new Set(); this.delivery = Promise.resolve(); this.disposed = false;
  }

  send(event) {
    if (this.disposed) return Promise.resolve({ skipped: true });
    const deliver = () => this.deliver(event);
    const result = this.delivery.then(deliver, deliver);
    this.delivery = result.catch(() => {});
    return result;
  }

  async deliver(event) {
    if (this.disposed) return { skipped: true };
    if (!event || typeof event.title !== 'string' || typeof event.message !== 'string') {
      throw new TypeError('Notification title and message must be strings.');
    }
    const sessionId = typeof event.sessionId === 'string' && event.sessionId.length > 0
      && event.sessionId.length <= 256 && !/[\x00-\x20\x7f]/.test(event.sessionId) ? event.sessionId : null;
    const previous = sessionId && this.bySession.get(sessionId);
    if (previous) await this.dismiss(previous);
    while (this.records.size >= this.maxPending) await this.dismiss(this.records.values().next().value);
    if (this.disposed) return { skipped: true };
    const args = ['--app-name=DeepSeek Harness', '--print-id'];
    if (this.iconPath) args.push('--icon=' + this.iconPath);
    if (!this.sound) args.push('--hint=boolean:suppress-sound:true');
    if (sessionId) args.push('--expire-time=0', '--action=default=打开会话', '--action=open-session=打开会话', '--activation-token-fd=3');
    else args.push('--expire-time=7000');
    args.push('--', notificationText(event.title, 512), escapeMarkup(notificationText(event.message, 8192)));
    const child = this.spawn('notify-send', args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
    const record = { child, sessionId, notificationId: null, action: null, token: '', stdout: '', stderr: '',
      cancelled: false, settled: false, startup: null, lifetime: null, finished: null, resolve: null, reject: null };
    const started = new Promise((resolve, reject) => { record.resolve = resolve; record.reject = reject; });
    record.finished = new Promise(resolve => { record.finish = resolve; });
    this.records.set(child, record);
    if (sessionId) this.bySession.set(sessionId, record);
    const settleStart = error => {
      if (record.settled) return;
      record.settled = true; clearTimeout(record.startup);
      if (error) record.reject(error);
      else record.resolve({ notificationId: record.notificationId, sessionId });
    };
    const readLine = line => {
      if (record.notificationId === null && /^[1-9][0-9]*$/.test(line) && Number(line) <= 0xffffffff) {
        record.notificationId = Number(line); settleStart();
      } else if ((line === 'default' || line === 'open-session') && sessionId) record.action = 'default';
    };
    child.stdout?.on('data', chunk => {
      record.stdout += chunk.toString();
      let newline;
      while ((newline = record.stdout.indexOf('\n')) >= 0) {
        const line = record.stdout.slice(0, newline).trim(); record.stdout = record.stdout.slice(newline + 1); readLine(line);
      }
      if (record.stdout.length > 8192) { record.stdout = ''; void this.dismiss(record); }
    });
    child.stderr?.on('data', chunk => { record.stderr = (record.stderr + chunk.toString()).slice(-2048); });
    child.stdio?.[3]?.on('data', chunk => { record.token = (record.token + chunk.toString()).slice(0, 4096); });
    child.on('error', error => { settleStart(error); });
    child.once('close', (code, signal) => {
      if (record.stdout.trim()) readLine(record.stdout.trim());
      clearTimeout(record.startup); clearTimeout(record.lifetime);
      this.records.delete(child);
      if (sessionId && this.bySession.get(sessionId) === record) this.bySession.delete(sessionId);
      if (!record.settled) settleStart(record.cancelled ? new Error('Notification was cancelled before delivery.')
        : new Error('notify-send failed before delivery: ' + (record.stderr || String(code ?? signal))));
      record.finish();
      if (!record.cancelled && !this.disposed && code === 0 && record.action === 'default') {
        const activationToken = record.token.trim().replaceAll('\0', '');
        const task = Promise.resolve().then(() => this.onActivate({ sessionId, activationToken })).catch(error => {
          this.logger.error('KDE notification activation failed:', error);
        });
        this.activations.add(task); void task.finally(() => this.activations.delete(task));
      }
    });
    record.startup = setTimeout(() => {
      settleStart(new Error('notify-send did not acknowledge delivery within the startup deadline.'));
      void this.dismiss(record);
    }, this.startupTimeoutMs);
    if (sessionId) {
      record.lifetime = setTimeout(() => { void this.dismiss(record); }, this.maxLifetimeMs);
      record.lifetime.unref?.();
    }
    return started;
  }

  async dismiss(record) {
    if (!record || record.cancelled) return;
    record.cancelled = true; clearTimeout(record.startup); clearTimeout(record.lifetime);
    if (record.notificationId !== null) {
      try { await this.closeNative(record.notificationId); } catch { /* User/server may already have closed it. */ }
    }
    if (!this.records.has(record.child)) return;
    record.child.kill('SIGTERM');
    let watchdog;
    await Promise.race([record.finished, new Promise(resolve => {
      watchdog = setTimeout(() => { record.child.kill('SIGKILL'); resolve(); }, 750);
    })]);
    clearTimeout(watchdog);
    if (this.records.has(record.child)) await record.finished;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.all([...this.records.values()].map(record => this.dismiss(record)));
    await this.delivery;
    await Promise.allSettled([...this.activations]);
  }
}
