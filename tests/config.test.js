import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, apply } from '../index.js';
test('default configuration is loopback-only with a stable named profile, never a profile number', () => {
  const c = readConfig(); assert.equal(c.baseUrl, 'http://127.0.0.1:3080/');
  assert.equal(c.mcpUrl, 'http://127.0.0.1:3000/mcp'); assert.equal(c.profileName, 'default-release');
  assert.equal(c.defaultBrowserDesktop, 'userapp-Firefox-3S8SY3.desktop'); assert.equal(c.maxPending, 24);
});
test('rejects remote or credential-bearing endpoints and invalid capacity/deadlines', () => {
  for (const patch of [{baseUrl:'https://example.com/'},{mcpUrl:'http://remote:3000/mcp'},
    {mcpUrl:'http://secret:password@127.0.0.1:3000/mcp'},{maxPending:0},{maxPending:65},{timeoutMs:0},
    {profileName:''},{defaultBrowserDesktop:'../../evil.desktop'},{browserExecutable:'firefox'},{browserExecutable:'/tmp/browser\0'}]) assert.throws(() => readConfig(patch));
});
test('never emits a duplicate when an old upstream setting reenables the plain channel', async () => {
  const handlers = new Map(), cleanup = [], warnings = [];
  const ctx = { notify: {getConfig:()=>({channels:{system:{enabled:true}}})},
    webServer:{register:()=>()=>{}},
    logger:{info(){},warn:(...args)=>warnings.push(args),error(){}},
    on:(name,handler)=>handlers.set(name,handler), effect:fn=>cleanup.push(fn()) };
  apply(ctx, {sound:false}); const listener = handlers.get('notify/send');
  listener({title:'test',message:'test',metadata:{sessionId:'a'}}); listener({title:'test',message:'test'});
  assert.equal(warnings.length, 1); assert.equal(cleanup.length, 2); await cleanup[1](); cleanup[0]();
});
