import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createBrowserOpener } from '../browser-opener.js';

const base = 'http://127.0.0.1:3080/';
const profileName = 'default-release';
const desktop = 'userapp-Firefox-3S8SY3.desktop';
const tab = (id, url = base, index = 0, extra = {}) => ({ id, url, index, ...extra });
const window = (id, tabs, extra = {}) => ({ id, tabs, state: 'normal', incognito: false, ...extra });
const profile = (id = 1, windows = [window(1, [tab(10)])], name = profileName) => ({ profile_id: id, name, windows });
const result = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], structuredContent: typeof value === 'string' ? { result: value } : value, isError: false });

function harness({ profiles = [profile()], handler, commands, timeoutMs = 1000, profileName: configuredName = profileName, connectOverride, createAcknowledgement } = {}) {
  const state = { profiles, calls: [], commandCalls: [], connections: 0, closed: 0, maxActive: 0, active: 0, nextTab: 100 };
  const connect = connectOverride ?? (async () => {
    state.connections++; state.active++; state.maxActive = Math.max(state.maxActive, state.active);
    return {
      async callTool({ name, arguments: args }, options) {
        state.calls.push({ name, args, options });
        const overridden = await handler?.(name, args, state, options);
        if (overridden !== undefined) return overridden;
        if (name === 'profiles_list') return result({ profiles: state.profiles });
        if (name === 'tabs_create') {
          const p = state.profiles.find(p => p.profile_id === args.profile_id);
          p.windows.find(w => w.id === args.window_id).tabs.push(tab(state.nextTab++, args.url));
          return result('Created browser tab');
        }
        if (name === 'content_execute_script') {
          const match = args.code.match(/const request = (.*);/);
          const request = JSON.parse(match[1]);
          return result('Script result from tab: \n' + JSON.stringify({ ...request, type: 'dsh-kde-open-session-result', ok: true }));
        }
        if (name === 'navigation_go_to_url') {
          for (const p of state.profiles) for (const w of p.windows) {
            const t = w.tabs.find(t => t.id === args.tab_id);
            if (t && p.profile_id === args.profile_id) t.url = args.url;
          }
        }
        return result('Success');
      },
      async close() { state.closed++; state.active--; },
    };
  });
  const runCommand = async (name, args, options) => {
    state.commandCalls.push({ name, args, options });
    const supplied = await commands?.(name, args, state, options);
    return supplied ?? { exitCode: 0, stdout: desktop + '\n', stderr: '' };
  };
  const opener = createBrowserOpener({ baseUrl: base, mcpUrl: 'http://127.0.0.1:3000/mcp', profileName: configuredName, defaultBrowserDesktop: desktop, timeoutMs, connect, runCommand, createAcknowledgement });
  return { opener, state };
}

test('reuses first local tab ordered by window id and tab index; restores before focusing', async () => {
  const { opener, state } = harness({ profiles: [profile(8, [
    window(7, [tab(71, base, 0)]),
    window(2, [tab(22, base, 5), tab(21, 'http://localhost:3080/', 1)], { state: 'minimized' }),
  ])] });
  const opened = await opener.openSession('session-a');
  assert.deepEqual(opened, { sessionId: 'session-a', profileId: 8, tabId: 21, windowId: 2, reused: true, mode: 'bridge', launchedBrowser: false, navigationConfirmed: true });
  assert.deepEqual(state.calls.map(c => c.name), ['profiles_list', 'update_window', 'tabs_switch', 'focus_window', 'content_execute_script']);
  assert.equal(state.calls[1].args.state, 'normal');
  assert.equal(state.closed, 1);
  assert.deepEqual(state.commandCalls.map(c => c.name), ['xdg-settings']);
});

test('ignores other origins, protocols, ports and private windows/tabs', async () => {
  const { opener, state } = harness({ profiles: [profile(1, [
    window(1, [tab(1, 'https://arch.example.test/'), tab(2, 'http://evil.test:3080/'), tab(3, 'http://127.0.0.1:3081/'), tab(4, 'https://127.0.0.1:3080/'), tab(5, base, 4, { incognito: true }), tab(6, base, 5, { cookieStoreId: 'firefox-private' }), tab(7, base, 6)]),
    window(0, [tab(8)], { incognito: true }),
  ])] });
  assert.equal((await opener.openSession('s')).tabId, 7);
  const targeted = state.calls.filter(c => c.args.tab_id !== undefined).map(c => c.args.tab_id);
  assert.deepEqual(targeted, [7, 7]);
});

test('creates exactly one tab when none match and uses URL-encoded session query', async () => {
  const { opener, state } = harness({ profiles: [profile(5, [window(3, [tab(1, 'https://remote.invalid/')])])] });
  const opened = await opener.openSession('session/?&雪');
  assert.equal(opened.mode, 'created');
  assert.equal(opened.reused, false);
  assert.equal(opened.navigationConfirmed, false);
  const creates = state.calls.filter(c => c.name === 'tabs_create');
  assert.equal(creates.length, 1);
  assert.equal(new URL(creates[0].args.url).searchParams.get('dsh-kde-session'), 'session/?&雪');
  assert.equal(state.calls.some(c => c.name === 'content_execute_script'), false);
  assert.equal(state.closed, 1);
});

test('concurrent clicks serialize and cannot create duplicate tabs', async () => {
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])] });
  const [first, second, third] = await Promise.all([opener.openSession('a'), opener.openSession('b'), opener.openSession('c')]);
  assert.equal(first.mode, 'created');
  assert.equal(second.mode, 'bridge');
  assert.equal(third.tabId, first.tabId);
  assert.equal(state.calls.filter(c => c.name === 'tabs_create').length, 1);
  assert.equal(state.maxActive, 1);
  assert.equal(state.connections, 3);
  assert.equal(state.closed, 3);
});

test('each click rediscovers dynamic profile and tab identities', async () => {
  const { opener, state } = harness();
  assert.equal((await opener.openSession('a')).profileId, 1);
  state.profiles = [profile(91, [window(11, [tab(24)])])];
  assert.equal((await opener.openSession('b')).profileId, 91);
  const secondSwitch = state.calls.filter(c => c.name === 'tabs_switch')[1];
  assert.deepEqual(secondSwitch.args, { profile_id: 91, tab_id: 24 });
});

test('rejects duplicate configured profile names without touching any tab', async () => {
  const { opener, state } = harness({ profiles: [profile(1), profile(2)] });
  await assert.rejects(opener.openSession('a'), { code: 'PROFILE_AMBIGUOUS' });
  assert.deepEqual(state.calls.map(c => c.name), ['profiles_list']);
  assert.equal(state.closed, 1);
});

test('rejects multiple profiles without an explicit profileName', async () => {
  const { opener } = harness({ profiles: [profile(1), profile(2, [], 'other')], profileName: '' });
  await assert.rejects(opener.openSession('a'), { code: 'PROFILE_AMBIGUOUS' });
});

test('does not open the default browser to work around a missing configured profile', async () => {
  const { opener, state } = harness({ profiles: [profile(1, [], 'other')] });
  await assert.rejects(opener.openSession('a'), { code: 'PROFILE_NOT_FOUND' });
  assert.equal(state.commandCalls.length, 0);
});

test('semantic bridge refusal is surfaced and never navigates or creates a tab', async () => {
  const { opener, state } = harness({ handler(name, args) {
    if (name !== 'content_execute_script') return;
    const request = JSON.parse(args.code.match(/const request = (.*);/)[1]);
    return result('Script result: \n' + JSON.stringify({ ...request, type: 'dsh-kde-open-session-result', ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Unknown session' } }));
  } });
  await assert.rejects(opener.openSession('a'), { code: 'BRIDGE_REJECTED', message: 'Unknown session' });
  assert.equal(state.calls.some(c => ['navigation_go_to_url', 'tabs_create'].includes(c.name)), false);
  assert.equal(state.closed, 1);
});

test('an old page without a listener falls back to navigation in the same tab', async () => {
  const { opener, state } = harness({ handler(name, args) {
    if (name !== 'content_execute_script') return;
    const request = JSON.parse(args.code.match(/const request = (.*);/)[1]);
    return result(JSON.stringify({ ...request, type: 'dsh-kde-open-session-result', ok: false, error: { code: 'BRIDGE_MISSING' } }));
  } });
  const opened = await opener.openSession('a');
  assert.equal(opened.mode, 'navigation');
  assert.equal(opened.tabId, 10);
  assert.equal(opened.navigationConfirmed, false);
  const navigation = state.calls.find(c => c.name === 'navigation_go_to_url');
  assert.equal(navigation.args.tab_id, 10);
  assert.equal(new URL(navigation.args.url).searchParams.get('dsh-kde-session'), 'a');
  assert.equal(state.calls.some(c => c.name === 'tabs_create'), false);
});

test('script transport errors degrade to the same tab, not xdg-open', async () => {
  const { opener, state } = harness({ handler(name) { if (name === 'content_execute_script') throw new Error('Extension script denied'); } });
  assert.equal((await opener.openSession('a')).mode, 'navigation');
  assert.deepEqual(state.commandCalls.map(c => c.name), ['xdg-settings']);
});

test('script deadline leaves room for a same-tab navigation fallback', async () => {
  const { opener, state } = harness({ timeoutMs: 160, handler(name) { if (name === 'content_execute_script') return new Promise(() => {}); } });
  assert.equal((await opener.openSession('a')).mode, 'navigation');
  assert.equal(state.closed, 1);
});

test('an overall timeout closes the client and does not launch a browser', async () => {
  const { opener, state } = harness({ timeoutMs: 35, handler(name) { if (name === 'profiles_list') return new Promise(() => {}); } });
  await assert.rejects(opener.openSession('a'), { code: 'TIMEOUT' });
  assert.equal(state.closed, 1);
  assert.equal(state.commandCalls.length, 0);
});

test('a failed MCP connection never guesses that Firefox is absent', async () => {
  const { opener, state } = harness({ connectOverride: async () => { throw new Error('MCP offline'); } });
  await assert.rejects(opener.openSession('a'), { code: 'BROWSER_OPEN_FAILED' });
  assert.equal(state.commandCalls.length, 0);
});

test('no connected profile but a running Firefox refuses extra tabs', async () => {
  const { opener, state } = harness({ profiles: [], commands(name) { if (name === 'pgrep') return { exitCode: 0, stdout: '123', stderr: '' }; } });
  await assert.rejects(opener.openSession('a'), { code: 'BROWSER_BRIDGE_UNAVAILABLE' });
  assert.deepEqual(state.commandCalls.map(c => c.name), ['xdg-settings', 'pgrep']);
});

test('unverifiable process state never launches a browser', async () => {
  const { opener, state } = harness({ profiles: [], commands(name) { if (name === 'pgrep') return { exitCode: 2, stdout: '', stderr: 'bad' }; } });
  await assert.rejects(opener.openSession('a'), { code: 'BROWSER_PROCESS_UNVERIFIED' });
  assert.equal(state.commandCalls.some(c => c.name === 'xdg-open'), false);
});

test('launches only the verified default browser when Firefox is stopped', async () => {
  const { opener, state } = harness({ profiles: [], commands(name, args, state) {
    if (name === 'pgrep') return { exitCode: 1, stdout: '', stderr: '' };
    if (name === 'xdg-open') { state.profiles = [profile(88, [window(3, [tab(50, args[0])])])]; return { exitCode: 0, stdout: '', stderr: '' }; }
  } });
  const opened = await opener.openSession('a', { activationToken: 'token-for-launch' });
  assert.equal(opened.launchedBrowser, true);
  assert.equal(opened.reused, false);
  assert.equal(opened.profileId, 88);
  assert.equal(state.commandCalls.find(c => c.name === 'xdg-open').options.env.XDG_ACTIVATION_TOKEN, 'token-for-launch');
  assert.equal(state.calls.some(c => c.name === 'tabs_create'), false);
});

test('a changed default browser blocks launching', async () => {
  const { opener, state } = harness({ profiles: [], commands(name) {
    if (name === 'pgrep') return { exitCode: 1, stdout: '', stderr: '' };
    if (name === 'xdg-settings') return { exitCode: 0, stdout: 'other-browser.desktop', stderr: '' };
  } });
  await assert.rejects(opener.openSession('a'), { code: 'DEFAULT_BROWSER_CHANGED' });
  assert.equal(state.commandCalls.some(c => c.name === 'xdg-open'), false);
});

test('a launch returning zero is not success without a connected extension', async () => {
  const { opener, state } = harness({ profiles: [], timeoutMs: 45, commands(name) {
    if (name === 'pgrep') return { exitCode: 1, stdout: '', stderr: '' };
  } });
  await assert.rejects(opener.openSession('a'), { code: 'TIMEOUT' });
  assert.equal(state.commandCalls.filter(c => c.name === 'xdg-open').length, 1);
  assert.equal(state.closed, 1);
});

test('MCP isError and textual errors are not interpreted as success', async () => {
  for (const reply of [{ isError: true, content: [{ type: 'text', text: 'denied' }] }, result('Error focusing window')]) {
    const { opener, state } = harness({ handler(name) { if (name === 'focus_window') return reply; } });
    await assert.rejects(opener.openSession('a'), { code: 'MCP_TOOL_FAILED' });
    assert.equal(state.closed, 1);
  }
});

test('private-only windows are never used for tab creation', async () => {
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [tab(3)], { incognito: true })])] });
  await assert.rejects(opener.openSession('a'), { code: 'NO_NORMAL_WINDOW' });
  assert.equal(state.calls.some(c => c.name === 'tabs_create'), false);
});

test('caller cancellation and disposal stop requests and future queued clicks', async () => {
  const controller = new AbortController();
  const { opener, state } = harness({ handler(name) { if (name === 'profiles_list') return new Promise(() => {}); } });
  const pending = opener.openSession('a', { signal: controller.signal });
  controller.abort(new Error('Caller cancelled'));
  await assert.rejects(pending, /Caller cancelled/);
  await opener.dispose();
  await assert.rejects(opener.openSession('b'), { code: 'DISPOSED' });
  assert.equal(state.closed, state.connections);
});

test('rejects remote base/mcp endpoints and invalid session identities', async () => {
  assert.throws(() => createBrowserOpener({ baseUrl: 'http://remote.invalid/' }), { code: 'INVALID_BASE_URL' });
  assert.throws(() => createBrowserOpener({ mcpUrl: 'https://remote.invalid/mcp' }), { code: 'INVALID_MCP_URL' });
  const { opener } = harness();
  await assert.rejects(opener.openSession(''), { code: 'INVALID_SESSION_ID' });
});

test('generated page script uses same-origin postMessage, ignores foreign messages and safely encodes session IDs', async () => {
  const sessionId = '";throw/**/new/**/Error("injection");//雪';
  let receivedSession;
  const { opener } = harness({ async handler(name, args) {
    if (name !== 'content_execute_script') return;
    let receive;
    const origin = 'http://127.0.0.1:3080';
    const fakeWindow = {
      addEventListener(type, listener) { assert.equal(type, 'message'); receive = listener; },
      removeEventListener() {},
      postMessage(request, targetOrigin) {
        assert.equal(targetOrigin, origin);
        receivedSession = request.sessionId;
        const reply = { ...request, type: 'dsh-kde-open-session-result', ok: true };
        receive({ source: fakeWindow, origin: 'https://foreign.invalid', data: { ...reply, ok: false } });
        receive({ source: {}, origin, data: { ...reply, ok: false } });
        receive({ source: fakeWindow, origin, data: { ...reply, requestId: 'unrelated', ok: false } });
        receive({ source: fakeWindow, origin, data: reply });
      },
    };
    const response = await runInNewContext(args.code, { window: fakeWindow, location: { origin }, setTimeout, clearTimeout });
    return result('Script result from tab 10:\n' + response);
  } });
  assert.equal((await opener.openSession(sessionId)).mode, 'bridge');
  assert.equal(receivedSession, sessionId);
});

test('a queued request cancelled before execution does not establish another connection', async () => {
  const { opener, state } = harness();
  const first = opener.openSession('a');
  const cancellation = new AbortController();
  const second = opener.openSession('b', { signal: cancellation.signal });
  cancellation.abort(new Error('Queued request cancelled'));
  const rejected = assert.rejects(second, /Queued request cancelled/);
  await first;
  await rejected;
  assert.equal(state.connections, 1);
  assert.equal(state.closed, 1);
});

test('same-origin API and asset paths are not DSH application tabs', async () => {
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [
    tab(1, base + 'api/sessions', 0), tab(2, base + 'assets/app.js', 1),
    tab(3, base + '?keep=1#draft', 2),
  ])])] });
  const opened = await opener.openSession('s');
  assert.equal(opened.tabId, 3);
  assert.equal(state.calls.some(c => c.args.tab_id === 1 || c.args.tab_id === 2), false);
  assert.equal(state.profiles[0].windows[0].tabs[2].url, base + '?keep=1#draft');
});

test('an API-only local tab causes one new root application tab instead of being reused', async () => {
  const apiUrl = base + 'api/status';
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [tab(1, apiUrl)])])] });
  const opened = await opener.openSession('s');
  assert.equal(opened.reused, false);
  assert.equal(opened.mode, 'created');
  assert.equal(state.calls.filter(c => c.name === 'tabs_create').length, 1);
  assert.equal(state.profiles[0].windows[0].tabs[0].url, apiUrl);
  assert.equal(state.calls.some(c => c.args.tab_id === 1), false);
});

test('every click verifies the configured default desktop before any tab action', async () => {
  let currentDesktop = desktop;
  const { opener, state } = harness({ commands(name, args, state) {
    assert.equal(name, 'xdg-settings');
    assert.deepEqual(args, ['get', 'default-web-browser']);
    return { exitCode: 0, stdout: currentDesktop + '\n', stderr: '' };
  } });
  await opener.openSession('first');
  const before = state.calls.length;
  currentDesktop = 'another-browser.desktop';
  await assert.rejects(opener.openSession('second'), { code: 'DEFAULT_BROWSER_CHANGED' });
  assert.deepEqual(state.calls.slice(before).map(c => c.name), ['profiles_list']);
  assert.equal(state.commandCalls.length, 2);
  assert.equal(state.closed, 2);
});

test('session identifiers match Client length and whitespace/control restrictions before connecting', async () => {
  const { opener, state } = harness();
  for (const value of ['', ' '.repeat(2), 'leading space', 'trailing ', '\n', 'x\t', 'x\u0000', 'x\u007f', 'x'.repeat(257), null, 1]) {
    await assert.rejects(opener.openSession(value), { code: 'INVALID_SESSION_ID' });
  }
  assert.equal(state.connections, 0);
  assert.equal(state.commandCalls.length, 0);
  assert.equal((await opener.openSession('x'.repeat(256))).navigationConfirmed, true);
});

test('same-tab URL fallback preserves existing query and hash and reports navigation unconfirmed', async () => {
  const existing = base + '?keep=1#draft';
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [tab(10, existing)])])], handler(name) {
    if (name === 'content_execute_script') throw new Error('No page bridge');
  } });
  const opened = await opener.openSession('next');
  assert.equal(opened.navigationConfirmed, false);
  const url = new URL(state.calls.find(c => c.name === 'navigation_go_to_url').args.url);
  assert.equal(url.searchParams.get('keep'), '1');
  assert.equal(url.searchParams.get('dsh-kde-session'), 'next');
  assert.equal(url.hash, '#draft');
});

function acknowledgementFixture(reply, waitOverride) {
  const state = { created: [], deadlines: [], waits: [], disposed: 0 };
  return {
    state,
    createAcknowledgement(sessionId, { expiresAt }) {
      state.created.push(sessionId);
      state.deadlines.push(expiresAt);
      return {
        token: 'activation-' + state.created.length,
        expiresAt,
        async wait(signal) {
          state.waits.push(signal);
          return waitOverride ? waitOverride(signal, sessionId) : (reply ?? { ok: true, sessionId, selectedSessionId: sessionId, activePanelId: null });
        },
        dispose() { state.disposed++; },
      };
    },
  };
}

test('created pages require matching Host acknowledgement and carry the activation nonce', async () => {
  const ack = acknowledgementFixture();
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])], createAcknowledgement: ack.createAcknowledgement });
  const opened = await opener.openSession('created');
  assert.equal(opened.mode, 'created');
  assert.equal(opened.navigationConfirmed, true);
  const url = new URL(state.calls.find(c => c.name === 'tabs_create').args.url);
  assert.equal(url.searchParams.get('dsh-kde-session'), 'created');
  assert.equal(url.searchParams.get('dsh-kde-activation'), 'activation-1');
  assert.equal(url.searchParams.get('dsh-kde-expires'), String(ack.state.deadlines[0]));
  assert.deepEqual(ack.state.created, ['created']);
  assert.equal(ack.state.waits.length, 1);
  assert.equal(ack.state.waits[0].aborted, false);
  assert.equal(ack.state.disposed, 1);
  assert.equal(state.closed, 1);
});

test('same-tab URL fallback requires Host acknowledgement with the same activation nonce', async () => {
  const ack = acknowledgementFixture();
  const { opener, state } = harness({ createAcknowledgement: ack.createAcknowledgement, handler(name) {
    if (name === 'content_execute_script') throw new Error('Legacy page');
  } });
  const opened = await opener.openSession('fallback');
  assert.equal(opened.mode, 'navigation');
  assert.equal(opened.navigationConfirmed, true);
  const url = new URL(state.calls.find(c => c.name === 'navigation_go_to_url').args.url);
  assert.equal(url.searchParams.get('dsh-kde-activation'), 'activation-1');
  assert.equal(url.searchParams.get('dsh-kde-session'), 'fallback');
  assert.equal(url.searchParams.get('dsh-kde-expires'), String(ack.state.deadlines[0]));
  assert.equal(ack.state.waits.length, 1);
  assert.equal(ack.state.disposed, 1);
});

test('Host acknowledgement must confirm exact session identity and no covering panel', async () => {
  for (const reply of [
    { ok: false, sessionId: 's', error: 'Session does not exist' },
    { ok: true, sessionId: 'other', selectedSessionId: 's', activePanelId: null },
    { ok: true, sessionId: 's', selectedSessionId: 'other', activePanelId: null },
    { ok: true, sessionId: 's', selectedSessionId: 's', activePanelId: 'files' },
  ]) {
    const ack = acknowledgementFixture(reply);
    const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])], createAcknowledgement: ack.createAcknowledgement });
    await assert.rejects(opener.openSession('s'), { code: 'NAVIGATION_REJECTED' });
    assert.equal(ack.state.disposed, 1);
    assert.equal(state.closed, 1);
  }
});

test('Host acknowledgement timeout disposes its handle and closes the MCP client', async () => {
  const ack = acknowledgementFixture(undefined, () => new Promise(() => {}));
  const started = Date.now();
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])], createAcknowledgement: ack.createAcknowledgement, timeoutMs: 340 });
  await assert.rejects(opener.openSession('timeout'), { code: 'TIMEOUT' });
  assert.ok(Date.now() - started < 250, 'Host ACK wait must preserve its 250ms headroom rather than reset to the whole timeout.');
  assert.equal(ack.state.waits.length, 1);
  assert.equal(ack.state.waits[0].aborted, true);
  assert.equal(ack.state.disposed, 1);
  assert.equal(state.closed, 1);
});

test('a fast successful page bridge skips Host waiting but still disposes the handle', async () => {
  const ack = acknowledgementFixture(undefined, () => { throw new Error('Must not wait'); });
  const { opener } = harness({ createAcknowledgement: ack.createAcknowledgement });
  assert.equal((await opener.openSession('fast')).navigationConfirmed, true);
  assert.equal(ack.state.waits.length, 0);
  assert.equal(ack.state.disposed, 1);
});

test('a Client that already consumed the URL query can still be confirmed by Host ACK', async () => {
  const ack = acknowledgementFixture();
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])], createAcknowledgement: ack.createAcknowledgement, handler(name, args, state) {
    if (name === 'tabs_create') {
      state.profiles[0].windows[0].tabs.push(tab(500, base));
      return result('Created tab whose Client has already consumed its query');
    }
  } });
  const opened = await opener.openSession('quick');
  assert.equal(opened.tabId, 500);
  assert.equal(opened.mode, 'created');
  assert.equal(opened.navigationConfirmed, true);
  assert.equal(state.calls.filter(c => c.name === 'tabs_create').length, 1);
  assert.equal(ack.state.disposed, 1);
});

test('preflight failures also dispose already allocated Host acknowledgement handles', async () => {
  const ack = acknowledgementFixture();
  const { opener } = harness({ profiles: [profile(1), profile(2)], createAcknowledgement: ack.createAcknowledgement });
  await assert.rejects(opener.openSession('ambiguous'), { code: 'PROFILE_AMBIGUOUS' });
  assert.equal(ack.state.waits.length, 0);
  assert.equal(ack.state.disposed, 1);
});

test('activation URLs use one absolute deadline with 250ms headroom and legacy factories remain compatible', async () => {
  let disposed = 0;
  let factoryOptions;
  const before = Date.now();
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [])])], createAcknowledgement: function (sessionId) {
    factoryOptions = arguments[1];
    return { token: 'legacy-token', wait: async () => ({ ok: true, sessionId, selectedSessionId: sessionId, activePanelId: null }), dispose() { disposed++; } };
  } });
  const opened = await opener.openSession('deadline');
  const after = Date.now();
  const expiresAt = factoryOptions.expiresAt;
  assert.ok(expiresAt >= before + 750 && expiresAt <= after + 750);
  const url = new URL(state.calls.find(c => c.name === 'tabs_create').args.url);
  assert.equal(Number(url.searchParams.get('dsh-kde-expires')), expiresAt);
  assert.equal(opened.navigationConfirmed, true);
  assert.equal(disposed, 1);
});

test('Host acknowledgement cannot extend or replace the absolute activation deadline', async () => {
  let disposed = 0;
  const { opener, state } = harness({ createAcknowledgement(sessionId, { expiresAt }) {
    return { token: 'token', expiresAt: expiresAt + 1, wait: async () => ({ ok: true }), dispose() { disposed++; } };
  } });
  await assert.rejects(opener.openSession('s'), { code: 'INVALID_ACKNOWLEDGEMENT' });
  assert.equal(state.connections, 0);
  assert.equal(disposed, 1);
});

test('URL fallback replaces all stale owned activation parameters while preserving other state', async () => {
  const ack = acknowledgementFixture();
  const oldUrl = base + '?dsh-kde-session=old&dsh-kde-activation=stale&dsh-kde-expires=1&keep=yes#draft';
  const { opener, state } = harness({ profiles: [profile(1, [window(1, [tab(10, oldUrl)])])], createAcknowledgement: ack.createAcknowledgement, handler(name) {
    if (name === 'content_execute_script') throw new Error('Legacy Client');
  } });
  await opener.openSession('fresh');
  const url = new URL(state.calls.find(c => c.name === 'navigation_go_to_url').args.url);
  assert.equal(url.searchParams.get('dsh-kde-session'), 'fresh');
  assert.equal(url.searchParams.get('dsh-kde-activation'), 'activation-1');
  assert.equal(url.searchParams.get('dsh-kde-expires'), String(ack.state.deadlines[0]));
  assert.equal(url.searchParams.get('keep'), 'yes');
  assert.equal(url.hash, '#draft');
});

test('a script delayed by extension approval cannot post a stale navigation request', async () => {
  let posted = false;
  const { opener, state } = harness({ async handler(name, args) {
    if (name !== 'content_execute_script') return;
    const response = await runInNewContext(args.code, { Date: { now: () => Date.now() + 10000 }, window: { postMessage() { posted = true; } } });
    return result('Script result from tab: \n' + response);
  } });
  await assert.rejects(opener.openSession('expired'), { code: 'BRIDGE_REJECTED' });
  assert.equal(posted, false);
  assert.equal(state.calls.some(c => c.name === 'navigation_go_to_url'), false);
});

test('production fast messages carry the Host nonce and a shorter absolute deadline', async () => {
  const ack = acknowledgementFixture();
  let request;
  const { opener } = harness({ createAcknowledgement: ack.createAcknowledgement, handler(name, args) {
    if (name === 'content_execute_script') request = JSON.parse(args.code.match(/const request = (.*);/)[1]);
  } });
  const opened = await opener.openSession('fast-token');
  assert.equal(opened.mode, 'bridge');
  assert.equal(request.navigationToken, 'activation-1');
  assert.equal(request.sessionId, 'fast-token');
  assert.ok(Number.isFinite(request.expiresAt));
  assert.ok(request.expiresAt < ack.state.deadlines[0]);
  assert.deepEqual(Object.keys(request).sort(), ['expiresAt', 'navigationToken', 'requestId', 'sessionId', 'type']);
  assert.equal(ack.state.waits.length, 0);
  assert.equal(ack.state.disposed, 1);
});

test('legacy isolated fast requests omit the optional token but still include a deadline', async () => {
  let request;
  const { opener } = harness({ handler(name, args) {
    if (name === 'content_execute_script') request = JSON.parse(args.code.match(/const request = (.*);/)[1]);
  } });
  await opener.openSession('no-host-token');
  assert.equal(Object.hasOwn(request, 'navigationToken'), false);
  assert.ok(Number.isFinite(request.expiresAt));
  assert.deepEqual(Object.keys(request).sort(), ['expiresAt', 'requestId', 'sessionId', 'type']);
});

test('fast script expiry is checked against its short deadline, not the later Host deadline', async () => {
  const ack = acknowledgementFixture();
  let posted = false;
  const { opener } = harness({ createAcknowledgement: ack.createAcknowledgement, async handler(name, args) {
    if (name !== 'content_execute_script') return;
    const request = JSON.parse(args.code.match(/const request = (.*);/)[1]);
    assert.ok(request.expiresAt + 1 < ack.state.deadlines[0]);
    const response = await runInNewContext(args.code, { Date: { now: () => request.expiresAt + 1 }, window: { postMessage() { posted = true; } } });
    return result('Script result: \n' + response);
  } });
  await assert.rejects(opener.openSession('short-expiry'), { code: 'BRIDGE_REJECTED' });
  assert.equal(posted, false);
  assert.equal(ack.state.disposed, 1);
});
