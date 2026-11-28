import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { NativeNotifications } from '../native-notifications.js';
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness(options = {}) {
  const calls = [], actions = [], closed = []; let nextId = 80;
  const spawn = (command, args, opts) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdio = [null, child.stdout, child.stderr, new PassThrough()]; child.kills = []; child.ended = false;
    child.end = (action, token = '') => {
      if (child.ended) return; child.ended = true;
      if (token) child.stdio[3].write(token + '\n');
      if (action) child.stdout.write(action + '\n');
      child.emit('close', 0, null);
    };
    child.kill = signal => { child.kills.push(signal); queueMicrotask(() => child.end()); return true; };
    calls.push({ command, args, opts, child });
    if (!options.noAcknowledge) queueMicrotask(() => child.stdout.write(String(nextId++) + '\n'));
    return child;
  };
  const manager = new NativeNotifications({ spawn, sound: false, maxPending: options.maxPending ?? 3,
    startupTimeoutMs: options.startupTimeoutMs ?? 500, onActivate: event => actions.push(event),
    closeNative: async id => { closed.push(id); } });
  return { manager, calls, actions, closed };
}
const event = (sessionId = 'session-a') => ({ title: 'DSH 提问', message: 'a < b & c', sessionId });

test('delivery acknowledges before a click and passes arguments without a shell', async () => {
  const h = harness();
  const result = await h.manager.send(event());
  assert.equal(result.notificationId, 80); assert.equal(h.actions.length, 0);
  assert.equal(h.calls[0].command, 'notify-send'); assert.equal(h.calls[0].opts.shell, undefined);
  assert.ok(h.calls[0].args.includes('--action=default=打开会话'));
  assert.ok(h.calls[0].args.includes('--activation-token-fd=3'));
  assert.deepEqual(h.calls[0].args.slice(-3), ['--', 'DSH 提问', 'a &lt; b &amp; c']);
  await h.manager.dispose();
});
test('a default action navigates once with its session and activation token', async () => {
  const h = harness(); await h.manager.send(event('right-session'));
  h.calls[0].child.end('default', 'kwin-activation-token'); await tick();
  assert.deepEqual(h.actions, [{ sessionId: 'right-session', activationToken: 'kwin-activation-token' }]);
  h.calls[0].child.emit('close', 0, null); await tick(); assert.equal(h.actions.length, 1);
  await h.manager.dispose();
});
test('dismissing or expiring a notification never navigates or answers', async () => {
  const h = harness(); await h.manager.send(event()); h.calls[0].child.end(); await tick();
  assert.deepEqual(h.actions, []); await h.manager.dispose();
});
test('the visible open-session button has exactly the same activation route as the body', async () => {
  const h = harness(); await h.manager.send(event('button-session'));
  assert.ok(h.calls[0].args.includes('--action=open-session=打开会话'));
  h.calls[0].child.end('open-session','button-token'); await tick();
  assert.deepEqual(h.actions,[{sessionId:'button-session',activationToken:'button-token'}]); await h.manager.dispose();
});
test('ordinary close still has no navigation action', async () => {
  const h = harness(); await h.manager.send(event()); h.calls[0].child.end(); await tick();
  assert.deepEqual(h.actions, []); await h.manager.dispose();
});
test('the newest notification for a session closes only that previous notification', async () => {
  const h = harness(); await h.manager.send(event('a')); await h.manager.send(event('b'));
  await h.manager.send(event('a'));
  assert.deepEqual(h.closed, [80]); assert.deepEqual(h.calls[0].child.kills, ['SIGTERM']);
  assert.deepEqual(h.calls[1].child.kills, []); await h.manager.dispose();
});
test('bounded pending notifications retire the oldest without navigating', async () => {
  const h = harness({ maxPending: 2 });
  await h.manager.send(event('a')); await h.manager.send(event('b')); await h.manager.send(event('c'));
  assert.deepEqual(h.closed, [80]); assert.deepEqual(h.calls[0].child.kills, ['SIGTERM']); assert.equal(h.actions.length, 0);
  await h.manager.dispose();
});
test('missing session metadata still displays a non-clickable native notification', async () => {
  const h = harness();
  await h.manager.send({ title: '状态', message: '无会话' });
  assert.equal(h.calls[0].args.some(arg => arg.startsWith('--action=')), false);
  h.calls[0].child.end(); await h.manager.dispose();
});
test('startup failures are bounded and terminate the helper', async () => {
  const h = harness({ noAcknowledge: true, startupTimeoutMs: 15 });
  await assert.rejects(h.manager.send(event()), /startup deadline/); await tick();
  assert.deepEqual(h.calls[0].child.kills, ['SIGTERM']); await h.manager.dispose();
});
test('dispose closes all live helpers and prevents future deliveries', async () => {
  const h = harness(); await h.manager.send(event('a')); await h.manager.send(event('b'));
  await h.manager.dispose(); assert.ok(h.calls.every(call => call.child.ended));
  assert.deepEqual(h.closed.sort(), [80, 81]); assert.deepEqual(await h.manager.send(event('c')), { skipped: true });
  assert.equal(h.calls.length, 2);
});
test('invalid payloads cannot become commands or cause a native process', async () => {
  const h = harness(); await assert.rejects(h.manager.send({ title: {}, message: 'x' }), /must be strings/);
  assert.equal(h.calls.length, 0); await h.manager.dispose();
});
