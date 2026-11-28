import { randomUUID } from 'node:crypto';
const PATH = '/dsh-kde-notification-links/ack';
const KEYS = new Set(['ok', 'sessionId', 'selectedSessionId', 'activePanelId', 'error']);
const response = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** One-use, bounded navigation receipts. Tokens authorize no DSH operation. */
export class NavigationAcknowledgements {
  constructor({ timeoutMs = 25000, capacity = 64, makeToken = randomUUID } = {}) {
    this.timeoutMs = timeoutMs; this.capacity = capacity; this.makeToken = makeToken; this.pending = new Map(); this.disposed = false;
  }
  create(sessionId, { expiresAt = Date.now() + this.timeoutMs } = {}) {
    if (this.disposed) throw new Error('Navigation acknowledgements are disposed.');
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + this.timeoutMs) throw new RangeError('Invalid navigation confirmation deadline.');
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) throw new TypeError('Invalid session identity.');
    if (this.pending.size >= this.capacity) throw new Error('Too many pending notification activations.');
    const token = this.makeToken();
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(token) || this.pending.has(token)) throw new Error('Invalid or duplicate navigation token.');
    let resolve; const promise = new Promise(done => { resolve = done; });
    const item = { sessionId, expiresAt, timer: null, settled: false, complete: null, retire: null };
    item.complete = value => {
      if (item.settled) return; item.settled = true; resolve(value);
    };
    item.retire = error => {
      clearTimeout(item.timer); this.pending.delete(token);
      item.complete({ ok: false, sessionId, error });
    };
    item.timer = setTimeout(() => item.retire('DSH navigation confirmation timed out.'), Math.max(1, expiresAt - Date.now()));
    this.pending.set(token, item);
    return { token, expiresAt,
      wait: signal => {
        if (!signal) return promise;
        if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Navigation cancelled.'));
        return new Promise((done, reject) => {
          const abort = () => reject(signal.reason ?? new Error('Navigation cancelled.'));
          signal.addEventListener('abort', abort, { once: true });
          promise.then(done, reject).finally(() => signal.removeEventListener('abort', abort));
        });
      },
      dispose: () => item.retire('Navigation request cancelled.'),
    };
  }
  receive(request) {
    if (request.method !== 'GET') return response(405, { ok: false, error: 'GET required.' });
    const url = new URL(request.url);
    if (url.pathname !== PATH) return response(404, { ok: false });
    const token = url.searchParams.get('token'); const item = this.pending.get(token);
    if (!item || this.disposed) return response(404, { ok: false });
    if (Date.now() >= item.expiresAt) {
      item.retire('DSH navigation confirmation timed out.');
      return response(410, { ok: false });
    }
    if (!url.searchParams.has('state')) return response(200, { ok: true, sessionId: item.sessionId, expiresAt: item.expiresAt });
    // A receipt settles once, but a successful handle stays probeable until its
    // caller finishes/disposes it. Firefox may restore tabs while the initial
    // query already acknowledged: the caller must still navigate its first tab.
    if (item.settled) return response(404, { ok: false });
    const encoded = url.searchParams.get('state');
    if (!encoded || encoded.length > 2048) return response(400, { ok: false });
    let state; try { state = JSON.parse(encoded); } catch { return response(400, { ok: false }); }
    if (!state || typeof state !== 'object' || Array.isArray(state) || Object.keys(state).some(key => !KEYS.has(key))
      || typeof state.ok !== 'boolean' || state.sessionId !== item.sessionId
      || (state.selectedSessionId !== null && typeof state.selectedSessionId !== 'string')
      || (state.activePanelId !== null && typeof state.activePanelId !== 'string')
      || (state.error !== undefined && typeof state.error !== 'string')) return response(400, { ok: false });
    const proved = state.ok && state.selectedSessionId === item.sessionId && state.activePanelId === null;
    item.complete({ ok: Boolean(proved), sessionId: item.sessionId, selectedSessionId: state.selectedSessionId,
      activePanelId: state.activePanelId, ...(!proved ? { error: (state.error || 'DSH did not select the requested session in its Conversation panel.').slice(0, 500) } : {}) });
    if (!proved) item.retire('DSH rejected this navigation.');
    return response(200, { ok: true });
  }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    for (const item of this.pending.values()) item.retire('Navigation acknowledgement service unloaded.');
    this.pending.clear();
  }
}
