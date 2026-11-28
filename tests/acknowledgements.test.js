import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationAcknowledgements } from '../acknowledgements.js';
const ackRequest = (handle, state, method = 'GET') => { const url = new URL('http://127.0.0.1:3080/dsh-kde-notification-links/ack'); url.searchParams.set('token', handle.token); url.searchParams.set('state', JSON.stringify(state)); return new Request(url, { method }); };
const state = sessionId => ({ok:true,sessionId,selectedSessionId:sessionId,activePanelId:null});
test('an exact Client selection receipt confirms once, including when delivered before wait', async () => {
  const a = new NavigationAcknowledgements(); const h = a.create('right-session'); const request = ackRequest(h,state('right-session'));
  assert.equal(a.receive(request).status,200); assert.equal((await h.wait()).ok,true); assert.equal(a.receive(request).status,404); a.dispose();
});
test('neither a wrong target nor arbitrary command fields can settle the receipt', async () => {
  const a = new NavigationAcknowledgements(); const h = a.create('right');
  assert.equal(a.receive(ackRequest(h,state('wrong'))).status,400);
  assert.equal(a.receive(ackRequest(h,{...state('right'),answer:'yes'})).status,400);
  assert.equal(a.receive(ackRequest(h,state('right'))).status,200); assert.equal((await h.wait()).ok,true); a.dispose();
});
test('wrong mainView or panel cannot be accepted as confirmed navigation', async () => {
  const a = new NavigationAcknowledgements(); const h = a.create('right');
  a.receive(ackRequest(h,{...state('right'),selectedSessionId:'other'})); assert.equal((await h.wait()).ok,false); a.dispose();
});
test('explicit Client failures preserve an actionable reason', async () => {
  const a = new NavigationAcknowledgements(); const h = a.create('gone');
  a.receive(ackRequest(h,{ok:false,sessionId:'gone',selectedSessionId:'old',activePanelId:null,error:'Session not found.'}));
  assert.match((await h.wait()).error,/not found/); a.dispose();
});
test('missing receipts time out and cannot be replayed later', async () => {
  const a = new NavigationAcknowledgements({timeoutMs:15}); const h = a.create('right');
  assert.match((await h.wait()).error,/timed out/); assert.equal(a.receive(ackRequest(h,state('right'))).status,404); a.dispose();
});
test('cancellation and unloading clear pending receipt lifetimes', async () => {
  const a = new NavigationAcknowledgements(); const h = a.create('right'); const c = new AbortController();
  const waiting = h.wait(c.signal); c.abort(new Error('cancelled-test')); await assert.rejects(waiting,/cancelled-test/);
  a.dispose(); assert.match((await h.wait()).error,/unloaded/); assert.throws(()=>a.create('later'),/disposed/);
});
test('receipt resources accept only their exact GET path and small structured payloads', () => {
  const a = new NavigationAcknowledgements(); const h = a.create('right');
  assert.equal(a.receive(ackRequest(h,state('right'),'POST')).status,405);
  assert.equal(a.receive(new Request('http://127.0.0.1:3080/elsewhere')).status,404);
  assert.equal(a.receive(ackRequest(h,{...state('right'),error:'x'.repeat(3000)})).status,400);
  assert.equal(a.receive(new Request('http://127.0.0.1:3080/dsh-kde-notification-links/ack?token=missing')).status,404); a.dispose();
});
test('bounded outstanding receipts fail safely rather than retaining unlimited work', () => {
  const a = new NavigationAcknowledgements({capacity:1}); const h = a.create('first'); assert.throws(()=>a.create('second'),/Too many/);
  h.dispose(); const next = a.create('second'); next.dispose(); a.dispose();
});
