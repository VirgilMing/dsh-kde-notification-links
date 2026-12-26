import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const OPEN = 'dsh-kde-open-session';
const STATUS = 'dsh-kde-navigation-status';
class Snapshot {
  listeners = new Set();
  constructor(value) { this.value = value; }
  getSnapshot = () => this.value;
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  set(value) { this.value = value; for (const listener of [...this.listeners]) listener(); }
}
class FakeWindow extends EventTarget {
  outgoing = []; timers = new Map(); timerDelays = new Map(); nextTimer = 0; messageListeners = new Set(); fetchCalls = [];
  constructor(href) {
    super(); this.location = new URL(href);
    this.AbortController = AbortController;
    this.history = { state: { retained: true }, calls: [], replaceState: (state, title, href) => {
      this.history.calls.push({ state, title, href }); this.location = new URL(href, this.location.href);
    } };
    this.__ModuleLoader__ = { load: definition => { this.definition = definition; } };
  }
  addEventListener(type, listener, ...rest) { if (type === 'message') this.messageListeners.add(listener); super.addEventListener(type, listener, ...rest); }
  removeEventListener(type, listener, ...rest) { if (type === 'message') this.messageListeners.delete(listener); super.removeEventListener(type, listener, ...rest); }
  postMessage(data, targetOrigin) { this.outgoing.push({ ...JSON.parse(JSON.stringify(data)), targetOrigin }); }
  fetch = (url, options) => {
    this.fetchCalls.push({ url, options });
    if (!new URL(url).searchParams.has('state')) return this.probeImpl?.(url, options) ?? Promise.resolve({ ok: true, status: 200,
      json: async () => ({ ok: true, sessionId: this.probeExpected?.sessionId ?? this.location.searchParams.get('dsh-kde-session'), expiresAt: this.probeExpected?.expiresAt ?? Number(this.location.searchParams.get('dsh-kde-expires')) }) });
    return this.fetchImpl?.(url, options) ?? Promise.resolve({ ok: true, status: 200 });
  };
  setTimeout = (callback, delay) => { const id = ++this.nextTimer; this.timers.set(id, callback); this.timerDelays.set(id, delay); return id; };
  clearTimeout = id => { this.timers.delete(id); this.timerDelays.delete(id); };
  expire() { for (const [id, callback] of [...this.timers]) { this.timers.delete(id); this.timerDelays.delete(id); callback(); } }
  receive(data, { origin = this.location.origin, source = this } = {}) {
    const event = new Event('message'); Object.assign(event, { data, origin, source }); this.dispatchEvent(event);
  }
}
function harness(options = {}) {
  const win = new FakeWindow(options.href ?? 'http://127.0.0.1:3080/');
  win.fetchImpl = options.fetch;
  win.probeImpl = options.probe; const clock = { now: options.now ?? Date.now() };
  vm.runInNewContext(source, { window: win, URL, console, Date: { now: () => clock.now } });
  const plugin = win.definition.factory(() => { throw new Error('No runtime module imports are allowed'); });
  const rows = { a: { id: 'a', retainedBy: {} }, b: { id: 'b', retainedBy: {} } };
  const sessions = new Snapshot({ phase: options.ready === false ? 'loading' : 'ready', ids: ['a', 'b'], byId: rows });
  const workspaces = new Snapshot({ phase: options.ready === false ? 'loading' : 'ready', archivedSessionIds: options.archived ?? [], items: [{ workspaceId: 'wa', sessionIds: ['a'] }, { workspaceId: 'wb', sessionIds: ['b'] }] });
  const panels = new Snapshot({ activePanelId: 'plugins' });
  const effects = []; const calls = []; const warnings = []; let refreshCalls = 0;
  const select = (id, { panel = null } = {}) => {
    const byId = Object.fromEntries(Object.entries(sessions.getSnapshot().byId).map(([key, row]) => [key, { ...row, retainedBy: key === id ? { mainView: 1 } : {} }]));
    sessions.set({ ...sessions.getSnapshot(), byId }); panels.set({ activePanelId: panel });
  };
  const ctx = {
    logger: { warn(message) { warnings.push(message); } },
    effect(callback) { effects.push(callback()); }, sessions: { list: sessions }, workspaces: { list: workspaces }, layout: { panelInfo: panels },
    uiWorkspace: { openSession(id) { calls.push(id); if (options.throwOpen) throw new Error('open failed'); if (options.autoSelect !== false) select(id); } },
  };
  if (typeof options.refresh === 'function') ctx.sessions.refresh = () => {
    refreshCalls += 1; return options.refresh({ sessions, workspaces, panels, calls, select });
  };
  for (const name of ['remote', 'tools', 'approval', 'userQuestions']) Object.defineProperty(ctx, name, { get() { throw new Error('Forbidden capability: ' + name); } });
  plugin.apply(ctx);
  const send = (sessionId, requestId = 'request-1', extra = {}) => {
    if (typeof extra.navigationToken === 'string' && Number.isSafeInteger(extra.expiresAt)) win.probeExpected = { sessionId, expiresAt: extra.expiresAt };
    win.receive({ type: OPEN, requestId, sessionId, ...extra });
  };
  const replies = () => win.outgoing.filter(message => message.type === OPEN + '-result');
  const dispose = () => { for (const effect of effects) effect?.(); };
  return { win, plugin, calls, sessions, workspaces, panels, send, replies, dispose, select, warnings, clock, get refreshCalls() { return refreshCalls; } };
}
function deferred() {
  let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
// A turn boundary drains cross-vm Promise adoption and the ACK cleanup chain.
async function flushPromises() { await new Promise(resolve => setImmediate(resolve)); }
function addSession(h, id) {
  h.sessions.set({ ...h.sessions.value, ids: [...h.sessions.value.ids, id],
    byId: { ...h.sessions.value.byId, [id]: { id, retainedBy: {} } } });
}
test('lazy factory uses only injected public navigation services', () => {
  const h = harness(); assert.equal(h.win.definition.id, '@local/dsh-kde-notification-links');
  assert.deepEqual(Array.from(h.plugin.inject), ['uiWorkspace', 'sessions', 'workspaces', 'layout']);
  assert.equal(h.calls.length, 0); h.dispose();
});

test('cold-start query waits for both catalogs and preserves other query/hash/history state', () => {
  const h = harness({ ready: false, href: 'http://127.0.0.1:3080/?keep=hello%20world&dsh-kde-session=b&other=2#retained' });
  assert.equal(h.calls.length, 0); h.sessions.set({ ...h.sessions.value, phase: 'ready' }); assert.equal(h.calls.length, 0);
  h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  assert.deepEqual(h.calls, ['b']); assert.equal(h.replies().at(-1).ok, true);
  assert.equal(h.replies().at(-1).currentSessionId, 'b'); assert.equal(h.replies().at(-1).activePanelId, null);
  assert.equal(h.sessions.value.byId.b.retainedBy.mainView, 1); assert.equal(h.sessions.value.byId.a.retainedBy.mainView, undefined);
  assert.equal(h.win.location.searchParams.get('keep'), 'hello world'); assert.equal(h.win.location.searchParams.get('other'), '2');
  assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.hash, '#retained');
  assert.deepEqual(h.win.history.calls[0].state, { retained: true }); assert.equal(h.win.timers.size, 0); h.dispose();
});

test('message navigation opens exact session and status reports real mainView and Conversation', () => {
  const h = harness(); h.send('a'); assert.deepEqual(h.calls, ['a']);
  assert.equal(h.replies()[0].sessionId, 'a'); assert.equal(h.replies()[0].currentSessionId, 'a');
  h.win.receive({ type: STATUS, requestId: 'status-1' }); const status = h.win.outgoing.at(-1);
  assert.equal(status.type, STATUS + '-result'); assert.equal(status.selectedSessionId, 'a'); assert.equal(status.currentSessionId, 'a');
  assert.equal(status.activePanelId, null); assert.ok(h.win.outgoing.every(reply => reply.targetOrigin === 'http://127.0.0.1:3080')); h.dispose();
});

test('ignores cross-origin, other-source, unrelated and response messages', () => {
  const h = harness(); const request = { type: OPEN, requestId: 'x', sessionId: 'a' };
  h.win.receive(request, { origin: 'https://attacker.invalid' }); h.win.receive(request, { source: {} });
  h.win.receive({ ...request, type: OPEN + '-result' }); h.win.receive({ ...request, type: 'answer' });
  assert.equal(h.calls.length, 0); assert.equal(h.win.outgoing.length, 0); h.dispose();
});

test('rejects invalid IDs, oversized fields and extra command/answer fields', () => {
  const h = harness(); for (const id of ['', 'with space', 'a'.repeat(257), null, 4, {}]) h.send(id, 'bad-' + h.win.outgoing.length);
  h.send('a', 'extra', { answer: 'approve', command: 'arbitrary' });
  assert.equal(h.replies().length, 7); assert.ok(h.replies().every(reply => !reply.ok && reply.error.includes('Invalid')));
  const count = h.win.outgoing.length; h.send('a', ''); h.send('a', 'x'.repeat(129)); assert.equal(h.win.outgoing.length, count);
  assert.equal(h.calls.length, 0); assert.equal(h.win.timers.size, 0); h.dispose();
});

test('missing and archived targets clearly fail without changing selection or consuming query', () => {
  const h = harness({ archived: ['a'], href: 'http://127.0.0.1:3080/?dsh-kde-session=missing&keep=1#x' });
  assert.match(h.replies()[0].error, /not found/); h.send('a'); assert.match(h.replies().at(-1).error, /Archived/);
  assert.equal(h.calls.length, 0); assert.equal(h.win.location.searchParams.get('dsh-kde-session'), 'missing'); h.dispose();
});

test('latest request supersedes queued startup query and prevents stale query replay', () => {
  const h = harness({ ready: false, href: 'http://127.0.0.1:3080/?dsh-kde-session=a&keep=1#x' }); h.send('b', 'latest');
  assert.equal(h.replies()[0].ok, false); assert.match(h.replies()[0].error, /Superseded/);
  h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  assert.deepEqual(h.calls, ['b']); assert.equal(h.replies().at(-1).requestId, 'latest'); assert.equal(h.replies().at(-1).ok, true);
  assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.searchParams.get('keep'), '1'); assert.equal(h.win.location.hash, '#x'); h.dispose();
});

test('a late older selection cannot acknowledge or reopen the superseded request', () => {
  const h = harness({ autoSelect: false }); h.send('a', 'older'); h.send('b', 'newer');
  h.select('a'); assert.deepEqual(h.calls, ['a', 'b']); assert.equal(h.replies().length, 1);
  h.select('b'); assert.equal(h.replies().at(-1).requestId, 'newer'); assert.equal(h.replies().at(-1).ok, true);
  assert.ok(!h.replies().some(reply => reply.requestId === 'older' && reply.ok)); h.dispose();
});

test('success waits for both mainView identity and the Conversation panel', () => {
  const h = harness({ autoSelect: false }); h.send('b'); h.select('b', { panel: 'plugins' });
  assert.equal(h.replies().length, 0); h.panels.set({ activePanelId: null }); assert.equal(h.replies().at(-1).ok, true); h.dispose();
});

test('status queries are read-only and do not supersede pending navigation', () => {
  const h = harness({ ready: false }); h.send('b'); h.win.receive({ type: STATUS, requestId: 'inspect' });
  assert.equal(h.win.outgoing.at(-1).selectedSessionId, null); assert.equal(h.replies().length, 0);
  h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  assert.deepEqual(h.calls, ['b']); assert.equal(h.replies().at(-1).ok, true); h.dispose();
});

test('duplicate requestIds do not rerun navigation or override later user selection', () => {
  const h = harness(); h.send('a', 'same'); h.send('a', 'same'); assert.deepEqual(h.calls, ['a']);
  h.select('b'); h.send('a', 'same'); assert.deepEqual(h.calls, ['a']); assert.equal(h.replies().at(-1).ok, false); h.dispose();
});

test('unloading clears listeners, catalog subscriptions, deadlines and queued work', () => {
  const h = harness({ ready: false }); h.send('b'); const count = h.win.outgoing.length; h.dispose(); h.dispose();
  assert.equal(h.win.messageListeners.size, 0); assert.equal(h.sessions.listeners.size, 0); assert.equal(h.workspaces.listeners.size, 0);
  assert.equal(h.panels.listeners.size, 0); assert.equal(h.win.timers.size, 0);
  h.send('a', 'after-unload'); h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  h.win.expire(); assert.equal(h.calls.length, 0); assert.equal(h.win.outgoing.length, count);
});

test('catalog and selection deadlines fail once, without polling or consuming a failed query', () => {
  const waiting = harness({ ready: false, href: 'http://127.0.0.1:3080/?dsh-kde-session=a' }); waiting.win.expire();
  assert.match(waiting.replies().at(-1).error, /catalogs/); assert.equal(waiting.win.timers.size, 0); assert.equal(waiting.win.location.searchParams.get('dsh-kde-session'), 'a'); waiting.dispose();
  const opening = harness({ autoSelect: false }); opening.send('a'); opening.win.expire(); assert.match(opening.replies().at(-1).error, /selection/); opening.dispose();
});

test('navigation failures are returned without granting any answering/approval capability', () => {
  const h = harness({ throwOpen: true }); h.send('a'); assert.equal(h.replies().at(-1).ok, false); assert.match(h.replies().at(-1).error, /open failed/);
  assert.equal(h.win.timers.size, 0); h.win.receive({ type: 'user-questions/answer', requestId: 'forbidden', sessionId: 'a' });
  assert.deepEqual(h.calls, ['a']); assert.equal(h.replies().length, 1); assert.ok(!source.includes('localStorage')); assert.ok(!source.includes('document.')); h.dispose();
});

test('ready catalogs refresh once when a new notification target precedes its catalog delta', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('new-session');
  assert.equal(h.refreshCalls, 1); assert.equal(h.replies().length, 0); assert.equal(h.calls.length, 0);
  addSession(h, 'new-session'); h.workspaces.set({ ...h.workspaces.value });
  assert.equal(h.refreshCalls, 1); assert.equal(h.calls.length, 0); refresh.resolve(); await flushPromises();
  assert.deepEqual(h.calls, ['new-session']); assert.equal(h.replies().at(-1).ok, true); assert.equal(h.win.timers.size, 0); h.dispose();
});

test('one successful refresh with a still-missing target ends in a clear not-found result', async () => {
  const h = harness({ refresh: async () => {} }); h.send('missing'); await flushPromises();
  assert.equal(h.refreshCalls, 1); assert.match(h.replies().at(-1).error, /not found/);
  h.sessions.set({ ...h.sessions.value }); assert.equal(h.refreshCalls, 1); assert.equal(h.calls.length, 0); h.dispose();
});

test('rejected and synchronously failed refreshes produce explicit failure and release deadlines', async () => {
  for (const refresh of [() => Promise.reject(new Error('network unavailable')), () => { throw new Error('network unavailable'); }]) {
    const h = harness({ refresh }); h.send('missing'); await flushPromises();
    assert.equal(h.refreshCalls, 1); assert.match(h.replies().at(-1).error, /Could not refresh.*network unavailable/);
    assert.equal(h.win.timers.size, 0); assert.equal(h.calls.length, 0); h.dispose();
  }
});

test('refresh timeout retains the original deadline and ignores its late success', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('late');
  assert.equal(h.win.timers.size, 1); h.win.expire(); assert.match(h.replies().at(-1).error, /refresh did not complete/);
  addSession(h, 'late'); refresh.resolve(); await flushPromises();
  assert.equal(h.replies().length, 1); assert.equal(h.calls.length, 0); assert.equal(h.refreshCalls, 1); h.dispose();
});

test('latest unknown target shares an in-flight refresh without resurrecting the superseded target', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('old-new', 'old'); h.send('latest-new', 'latest');
  assert.equal(h.refreshCalls, 1); assert.match(h.replies()[0].error, /Superseded/);
  addSession(h, 'old-new'); addSession(h, 'latest-new'); refresh.resolve(); await flushPromises();
  assert.deepEqual(h.calls, ['latest-new']); assert.equal(h.replies().at(-1).requestId, 'latest'); assert.equal(h.replies().at(-1).ok, true);
  assert.equal(h.refreshCalls, 1); h.dispose();
});

test('a failed old refresh cannot spoil a newer known target that already opened', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('unknown', 'old'); h.send('b', 'latest');
  assert.deepEqual(h.calls, ['b']); refresh.reject(new Error('old refresh failed')); await flushPromises();
  assert.equal(h.replies().length, 2); assert.equal(h.replies().at(-1).ok, true); assert.equal(h.replies().at(-1).requestId, 'latest'); h.dispose();
});

test('unload during refresh ignores late catalog updates and refresh settlement', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('late'); h.dispose();
  const replies = h.win.outgoing.length; addSession(h, 'late'); refresh.resolve(); await flushPromises();
  assert.equal(h.calls.length, 0); assert.equal(h.win.outgoing.length, replies); assert.equal(h.win.timers.size, 0);
});

test('a newly discovered archived target is still rejected after refresh', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise }); h.send('archived-late');
  addSession(h, 'archived-late'); h.workspaces.set({ ...h.workspaces.value, archivedSessionIds: ['archived-late'] });
  refresh.resolve(); await flushPromises(); assert.match(h.replies().at(-1).error, /Archived/); assert.equal(h.calls.length, 0); h.dispose();
});

const ACTIVATION_TOKEN = 'activation_nonce_0123456789';
function activationHref(sessionId = 'b', token = ACTIVATION_TOKEN, expiresAt = Date.now() + 15000) {
  const url = new URL('http://127.0.0.1:3080/?keep=hello%20world&callback=https%3A%2F%2Fattacker.invalid%2F#retained');
  url.searchParams.set('dsh-kde-session', sessionId); url.searchParams.set('dsh-kde-activation', token); url.searchParams.set('dsh-kde-expires', String(expiresAt)); return url.href;
}
function activationReport(h, index = 0) {
  const call = h.win.fetchCalls.filter(call => new URL(call.url).searchParams.has('state'))[index]; const url = new URL(call.url);
  return { call, url, state: JSON.parse(url.searchParams.get('state')) };
}

test('startup activation reports actual selected state by GET to one fixed same-origin endpoint', async () => {
  const h = harness({ href: activationHref() }); await flushPromises(); assert.deepEqual(h.calls, ['b']); assert.equal(h.win.fetchCalls.length, 2);
  const { call, url, state } = activationReport(h); assert.equal(url.origin, 'http://127.0.0.1:3080');
  assert.equal(url.pathname, '/dsh-kde-notification-links/ack'); assert.equal(url.searchParams.get('token'), ACTIVATION_TOKEN);
  assert.deepEqual(state, { ok: true, sessionId: 'b', selectedSessionId: 'b', activePanelId: null });
  assert.equal(call.options.method, 'GET'); assert.equal(call.options.credentials, 'same-origin'); assert.equal(call.options.cache, 'no-store');
  assert.equal(call.options.signal.aborted, false); assert.equal(h.replies().at(-1).ok, true);
  assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-expires'), false);
  assert.equal(h.win.location.searchParams.get('keep'), 'hello world'); assert.equal(h.win.location.searchParams.get('callback'), 'https://attacker.invalid/');
  assert.equal(h.win.location.hash, '#retained'); await flushPromises(); h.dispose(); assert.equal(call.options.signal.aborted, false);
});

test('failed paired activations report explicit error and clear all owned navigation fields', async () => {
  for (const scenario of [{ id: 'missing', options: {}, error: /not found/ },
    { id: 'a', options: { archived: ['a'] }, error: /Archived/ }, { id: 'a', options: { throwOpen: true }, error: /open failed/ }]) {
    const h = harness({ ...scenario.options, href: activationHref(scenario.id) }); await flushPromises(); const { state } = activationReport(h);
    assert.equal(state.ok, false); assert.equal(state.sessionId, scenario.id); assert.match(state.error, scenario.error);
    assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-expires'), false);
    assert.equal(h.win.location.searchParams.get('keep'), 'hello world'); assert.equal(h.win.location.hash, '#retained'); await flushPromises(); h.dispose();
  }
});

test('invalid, unbounded and non-URL-safe activation nonces are never reported', () => {
  for (const token of ['', 'short', 'with whitespace nonce', 'x'.repeat(129), 'callback=https://evil.invalid']) {
    const h = harness({ href: activationHref('b', token) }); assert.equal(h.win.fetchCalls.length, 0); assert.equal(h.replies().at(-1).ok, false); assert.equal(h.calls.length, 0);
    assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false); h.dispose();
  }
  const failed = harness({ href: activationHref('missing', 'bad token') }); assert.equal(failed.win.fetchCalls.length, 0);
  assert.equal(failed.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(failed.win.location.searchParams.has('dsh-kde-activation'), false); failed.dispose();
});

test('fast postMessage navigation without an activation nonce never makes an HTTP acknowledgment', () => {
  const h = harness(); h.send('b'); h.win.receive({ type: STATUS, requestId: 'status' });
  assert.equal(h.replies().at(-1).ok, true); assert.equal(h.win.fetchCalls.length, 0); h.dispose();
});

test('superseded startup activation reports failure once and never attaches its nonce to another session', async () => {
  const h = harness({ ready: false, href: activationHref('a') }); h.send('b', 'latest');
  assert.equal(h.win.fetchCalls.length, 1); const { state } = activationReport(h); assert.equal(state.ok, false); assert.equal(state.sessionId, 'a');
  assert.match(state.error, /Superseded/); assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false);
  h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  assert.deepEqual(h.calls, ['b']); assert.equal(h.win.fetchCalls.length, 1); assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); await flushPromises(); h.dispose();
});

test('activation deadline reports a failure and removes the target to prevent replay', async () => {
  const h = harness({ ready: false, href: activationHref('a') }); h.win.expire(); const { state } = activationReport(h);
  assert.equal(state.ok, false); assert.match(state.error, /catalogs/); assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false);
  assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false); h.sessions.set({ ...h.sessions.value, phase: 'ready' });
  h.workspaces.set({ ...h.workspaces.value, phase: 'ready' }); assert.equal(h.calls.length, 0); assert.equal(h.win.fetchCalls.length, 1); await flushPromises(); h.dispose();
});

test('activation fetch is nonblocking and aborted on unload without late warnings', async () => {
  const delivery = deferred(); const h = harness({ href: activationHref(), fetch: () => delivery.promise });
  await flushPromises();
  assert.deepEqual(h.calls, ['b']); assert.equal(h.replies().at(-1).ok, true); const { call } = activationReport(h);
  assert.equal(call.options.signal.aborted, false); h.dispose(); assert.equal(call.options.signal.aborted, true);
  delivery.reject(new Error('aborted transport')); await flushPromises(); assert.equal(h.warnings.length, 0); assert.equal(h.win.messageListeners.size, 0);
});

test('HTTP, rejected and synchronous activation transport failures only warn, never block navigation', async () => {
  for (const fetch of [() => Promise.resolve({ ok: false, status: 503 }), () => Promise.reject(new Error('network failed')),
    () => { throw new Error('transport failed'); }]) {
    const h = harness({ href: activationHref(), fetch }); await flushPromises(); assert.equal(h.replies().at(-1).ok, true);
    assert.deepEqual(h.calls, ['b']); assert.equal(h.warnings.length, 1); h.dispose();
  }
});

test('invalid startup target clears its nonce but cannot send an unpaired activation report', () => {
  const h = harness({ href: activationHref('with space') }); assert.equal(h.replies().at(-1).ok, false); assert.equal(h.win.fetchCalls.length, 0);
  assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false); h.dispose();
});

test('failed or cancelled activation URLs cannot replay as legacy links after a reload', async () => {
  for (const scenario of [{ready:false}, {probe:()=>Promise.resolve({ok:false,status:404})}, {archived:['b']}]) {
    const h=harness({...scenario,href:activationHref('b')});
    if(scenario.ready===false)h.win.expire(); await flushPromises();
    assert.equal(h.win.location.searchParams.has('dsh-kde-session'),false);
    const cleaned=h.win.location.href; h.dispose(); const reloaded=harness({href:cleaned}); await flushPromises();
    assert.deepEqual(reloaded.calls,[]); assert.equal(reloaded.win.location.searchParams.get('keep'),'hello world');
    assert.equal(reloaded.win.location.hash,'#retained'); reloaded.dispose();
  }
});

const NOW = 1800000000000;
const probeResponse = (sessionId, expiresAt) => ({ ok: true, status: 200, json: async () => ({ ok: true, sessionId, expiresAt }) });
const probeCalls = h => h.win.fetchCalls.filter(call => !new URL(call.url).searchParams.has('state'));
const reportCalls = h => h.win.fetchCalls.filter(call => new URL(call.url).searchParams.has('state'));

test('nonce-bearing URLs reject expired, missing, malformed or overlong future deadlines before open', async () => {
  for (const expires of [NOW - 1, NOW, NOW + 60001, 'not-a-time', NOW + 1.5, null]) {
    const url = new URL(activationHref('b', ACTIVATION_TOKEN, expires)); if (expires === null) url.searchParams.delete('dsh-kde-expires');
    const h = harness({ now: NOW, href: url.href }); assert.equal(h.calls.length, 0); assert.equal(probeCalls(h).length, 0);
    assert.equal(activationReport(h).state.ok, false); assert.match(activationReport(h).state.error, /expired|deadline/);
    assert.equal(h.win.location.searchParams.has('dsh-kde-session'), false); assert.equal(h.win.location.searchParams.has('dsh-kde-activation'), false);
    assert.equal(h.win.location.searchParams.has('dsh-kde-expires'), false); await flushPromises(); h.dispose();
  }
});

test('activation deadline timer is the smaller of twenty seconds and its remaining lifetime', () => {
  for (const [remaining, expected] of [[500, 500], [45000, 20000]]) {
    const h = harness({ ready: false, now: NOW, href: activationHref('b', ACTIVATION_TOKEN, NOW + remaining) });
    assert.deepEqual([...h.win.timerDelays.values()], [expected]); h.dispose();
  }
});

test('a startup request that expires while waiting for catalogs never validates or opens', async () => {
  const h = harness({ ready: false, now: NOW, href: activationHref('b', ACTIVATION_TOKEN, NOW + 1000) }); h.clock.now = NOW + 1001;
  h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  assert.equal(h.calls.length, 0); assert.equal(probeCalls(h).length, 0); assert.match(activationReport(h).state.error, /expired/); await flushPromises(); h.dispose();
});

test('catalog refresh settlement rechecks the absolute activation expiry', async () => {
  const refresh = deferred(); const h = harness({ refresh: () => refresh.promise, now: NOW, href: activationHref('new', ACTIVATION_TOKEN, NOW + 1000) });
  assert.equal(h.refreshCalls, 1); h.clock.now = NOW + 1001; refresh.resolve(); await flushPromises();
  assert.equal(h.calls.length, 0); assert.equal(probeCalls(h).length, 0); assert.match(activationReport(h).state.error, /expired/); h.dispose();
});

test('a Host probe that completes after expiry cannot trigger a late navigation', async () => {
  const gate = deferred(); const h = harness({ probe: () => gate.promise, now: NOW, href: activationHref('b', ACTIVATION_TOKEN, NOW + 1000) });
  assert.equal(probeCalls(h).length, 1); assert.equal(h.calls.length, 0); h.clock.now = NOW + 1001; gate.resolve(probeResponse('b', NOW + 1000)); await flushPromises();
  assert.equal(h.calls.length, 0); assert.match(activationReport(h).state.error, /expired/); h.dispose();
});

test('non-200, invalidated or mismatched Host activation tokens never navigate', async () => {
  for (const response of [{ ok: false, status: 410 }, probeResponse('a', NOW + 1000), probeResponse('b', NOW + 0.5),
    { ok: true, status: 200, json: async () => ({ ok: false, sessionId: 'b', expiresAt: NOW + 1000 }) }]) {
    const h = harness({ probe: async () => response, now: NOW, href: activationHref('b', ACTIVATION_TOKEN, NOW + 1000) }); await flushPromises();
    assert.equal(h.calls.length, 0); assert.equal(probeCalls(h).length, 1); assert.equal(activationReport(h).state.ok, false);
    assert.match(activationReport(h).state.error, /validate|match|not active/); h.dispose();
  }
});

test('same-target fast messages merge into the pending startup query without invalidating its token', async () => {
  const gate = deferred(); const h = harness({ ready: false, probe: () => gate.promise, now: NOW, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000) });
  const auth = { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 10000 };
  h.send('a', 'bridge-1', auth); h.send('a', 'bridge-2', auth); assert.equal(h.replies().length, 0); assert.equal(h.win.fetchCalls.length, 0);
  h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' }); h.send('a', 'bridge-3', auth);
  assert.equal(probeCalls(h).length, 1); assert.equal(reportCalls(h).length, 0); gate.resolve(probeResponse('a', NOW + 10000)); await flushPromises();
  assert.deepEqual(h.calls, ['a']); assert.equal(reportCalls(h).length, 1); assert.equal(h.replies().length, 4); assert.ok(h.replies().every(reply => reply.ok));
  assert.deepEqual(new Set(h.replies().map(reply => reply.requestId)), new Set(['dsh-kde-startup-query', 'bridge-1', 'bridge-2', 'bridge-3'])); h.dispose();
});

test('different-target supersession aborts a pending Host probe and ignores its late success', async () => {
  const gate = deferred(); const h = harness({ probe: () => gate.promise, now: NOW, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000) });
  const probe = probeCalls(h)[0]; h.send('b', 'different'); assert.equal(probe.options.signal.aborted, true); assert.deepEqual(h.calls, ['b']);
  gate.resolve(probeResponse('a', NOW + 10000)); await flushPromises(); assert.deepEqual(h.calls, ['b']); assert.equal(reportCalls(h).length, 1);
  assert.match(activationReport(h).state.error, /Superseded/); assert.equal(h.replies().at(-1).requestId, 'different'); assert.equal(h.replies().at(-1).ok, true); h.dispose();
});

test('unloading aborts a Host activation probe and suppresses late navigation or reports', async () => {
  const gate = deferred(); const h = harness({ probe: () => gate.promise, now: NOW, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000) });
  const probe = probeCalls(h)[0]; h.dispose(); assert.equal(probe.options.signal.aborted, true); gate.reject(new Error('aborted')); await flushPromises();
  assert.equal(h.calls.length, 0); assert.equal(reportCalls(h).length, 0); assert.equal(h.replies().length, 0); assert.equal(h.warnings.length, 0);
});

test('selection confirmation still enforces expiry after a valid Host probe', async () => {
  const h = harness({ autoSelect: false, now: NOW, href: activationHref('b', ACTIVATION_TOKEN, NOW + 1000) }); await flushPromises();
  assert.deepEqual(h.calls, ['b']); assert.equal(reportCalls(h).length, 0); h.clock.now = NOW + 1001; h.select('b');
  assert.equal(activationReport(h).state.ok, false); assert.match(activationReport(h).state.error, /expired/); await flushPromises(); h.dispose();
});

test('authenticated fast messages probe first and accept a later Host expiry using the shorter deadline', async () => {
  const h = harness({ autoSelect: false, now: NOW, probe: async () => probeResponse('b', NOW + 10000) });
  h.send('b', 'fast', { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 1000 }); assert.equal(h.calls.length, 0); await flushPromises();
  assert.deepEqual(h.calls, ['b']); assert.equal(probeCalls(h).length, 1); assert.deepEqual([...h.win.timerDelays.values()], [1000]);
  h.select('b'); assert.equal(h.replies().at(-1).ok, true); assert.equal(reportCalls(h).length, 0); h.dispose();
});

test('authenticated fast requests require a valid paired token and bounded absolute expiry', () => {
  const h = harness({ now: NOW }); const invalid = [{ navigationToken: ACTIVATION_TOKEN }, { expiresAt: NOW + 1000 },
    { navigationToken: 'bad', expiresAt: NOW + 1000 }, { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW - 1 },
    { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 60001 }, { navigationToken: ACTIVATION_TOKEN, expiresAt: '1800000001000' }];
  invalid.forEach((extra, index) => h.send('b', 'invalid-' + index, extra)); assert.equal(h.calls.length, 0); assert.equal(h.win.fetchCalls.length, 0);
  assert.equal(h.replies().length, invalid.length); assert.ok(h.replies().every(reply => !reply.ok)); h.dispose();
});

test('an invalidated fast navigation token cannot open a Session', async () => {
  const h = harness({ now: NOW, probe: async () => ({ ok: false, status: 410 }) });
  h.send('b', 'fast-cancelled', { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 1000 }); await flushPromises();
  assert.equal(h.calls.length, 0); assert.equal(h.replies().at(-1).ok, false); assert.equal(reportCalls(h).length, 0); h.dispose();
});

test('a fast probe completing after the script deadline cannot perform a late open', async () => {
  const gate = deferred(); const h = harness({ now: NOW, probe: () => gate.promise });
  h.send('b', 'late-fast', { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 500 }); h.clock.now = NOW + 501;
  gate.resolve(probeResponse('b', NOW + 10000)); await flushPromises(); assert.equal(h.calls.length, 0); assert.match(h.replies().at(-1).error, /expired/); h.dispose();
});

test('same-nonce query and fast aliases share one probe and honor the shorter fast lifetime', async () => {
  const gate = deferred(); const h = harness({ ready: false, now: NOW, probe: () => gate.promise, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000) });
  h.send('a', 'fast-alias', { navigationToken: ACTIVATION_TOKEN, expiresAt: NOW + 500 }); assert.equal(h.replies().length, 0);
  assert.deepEqual([...h.win.timerDelays.values()], [500]); h.sessions.set({ ...h.sessions.value, phase: 'ready' }); h.workspaces.set({ ...h.workspaces.value, phase: 'ready' });
  gate.resolve(probeResponse('a', NOW + 10000)); await flushPromises(); assert.deepEqual(h.calls, ['a']); assert.equal(probeCalls(h).length, 1);
  assert.equal(reportCalls(h).length, 1); assert.equal(h.replies().length, 2); assert.ok(h.replies().every(reply => reply.ok)); h.dispose();
});

test('different nonces for the same Session supersede rather than merging authorization lifetimes', async () => {
  const first = deferred(); const secondToken = 'second_activation_nonce_0123456789';
  const h = harness({ now: NOW, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000),
    probe: url => new URL(url).searchParams.get('token') === ACTIVATION_TOKEN ? first.promise : Promise.resolve(probeResponse('a', NOW + 10000)) });
  const oldProbe = probeCalls(h)[0]; h.send('a', 'new-nonce', { navigationToken: secondToken, expiresAt: NOW + 5000 }); await flushPromises();
  assert.equal(oldProbe.options.signal.aborted, true); assert.deepEqual(h.calls, ['a']); assert.equal(h.replies()[0].ok, false);
  assert.equal(h.replies().at(-1).requestId, 'new-nonce'); assert.equal(h.replies().at(-1).ok, true);
  first.resolve(probeResponse('a', NOW + 10000)); await flushPromises(); assert.deepEqual(h.calls, ['a']); h.dispose();
});

test('a catalog that becomes unready during the probe requires a fresh probe on its next ready state', async () => {
  const first = deferred(); let probes = 0; const h = harness({ now: NOW, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000),
    probe: () => ++probes === 1 ? first.promise : Promise.resolve(probeResponse('a', NOW + 10000)) });
  h.sessions.set({ ...h.sessions.value, phase: 'loading' }); first.resolve(probeResponse('a', NOW + 10000)); await flushPromises();
  assert.equal(h.calls.length, 0); assert.equal(probes, 1); h.sessions.set({ ...h.sessions.value, phase: 'ready' }); await flushPromises();
  assert.equal(probes, 2); assert.deepEqual(h.calls, ['a']); assert.equal(reportCalls(h).length, 1); h.dispose();
});

test('the direct post-probe open rechecks Session existence and archive state', async () => {
  for (const archive of [false, true]) {
    const gate = deferred(); const h = harness({ now: NOW, probe: () => gate.promise, href: activationHref('a', ACTIVATION_TOKEN, NOW + 10000) });
    if (archive) h.workspaces.set({ ...h.workspaces.value, archivedSessionIds: ['a'] });
    else { const byId = { ...h.sessions.value.byId }; delete byId.a; h.sessions.set({ ...h.sessions.value, byId, ids: ['b'] }); }
    gate.resolve(probeResponse('a', NOW + 10000)); await flushPromises(); assert.equal(h.calls.length, 0); assert.equal(activationReport(h).state.ok, false); h.dispose();
  }
});

test('the twenty-second Client ceiling is rechecked even if a live Host probe returns later', async () => {
  const gate = deferred(); const h = harness({ now: NOW, probe: () => gate.promise, href: activationHref('b', ACTIVATION_TOKEN, NOW + 45000) });
  h.clock.now = NOW + 20001; gate.resolve(probeResponse('b', NOW + 45000)); await flushPromises();
  assert.equal(h.calls.length, 0); assert.match(activationReport(h).state.error, /deadline has expired/); h.dispose();
});
