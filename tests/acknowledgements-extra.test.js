import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationAcknowledgements } from '../acknowledgements.js';
const probe = token => new Request('http://127.0.0.1:3080/dsh-kde-notification-links/ack?token=' + token);
test('liveness checks bind the session and expiry without consuming a receipt', async () => {
  const store = new NavigationAcknowledgements(); const handle = store.create('session-x');
  const first = await store.receive(probe(handle.token)).json(); const second = await store.receive(probe(handle.token)).json();
  assert.equal(first.ok,true); assert.equal(first.sessionId,'session-x'); assert.equal(first.expiresAt,handle.expiresAt); assert.deepEqual(second,first);
  const url = new URL(probe(handle.token).url); url.searchParams.set('state',JSON.stringify({ok:true,sessionId:'session-x',selectedSessionId:'session-x',activePanelId:null}));
  assert.equal(store.receive(new Request(url)).status,200); assert.equal((await handle.wait()).ok,true);
  assert.equal(store.receive(probe(handle.token)).status,200); handle.dispose();
  assert.equal(store.receive(probe(handle.token)).status,404); store.dispose();
});
test('cancelling a handle invalidates probes and blocks late receipts', async () => {
  const store = new NavigationAcknowledgements(); const handle = store.create('cancelled'); handle.dispose();
  assert.equal(store.receive(probe(handle.token)).status,404); assert.equal((await handle.wait()).ok,false); store.dispose();
});
test('explicit activation deadlines expire before a later generic store timeout', async () => {
  const store = new NavigationAcknowledgements({timeoutMs:1000}); const expiresAt = Date.now()+20; const handle = store.create('short',{expiresAt});
  assert.equal(handle.expiresAt,expiresAt); assert.match((await handle.wait()).error,/timed out/);
  assert.equal(store.receive(probe(handle.token)).status,404); store.dispose();
});
test('expired or excessively extended activation deadlines are rejected', () => {
  const store = new NavigationAcknowledgements({timeoutMs:1000});
  assert.throws(()=>store.create('old',{expiresAt:Date.now()-1}),/deadline/);
  assert.throws(()=>store.create('future',{expiresAt:Date.now()+2000}),/deadline/); store.dispose();
});
