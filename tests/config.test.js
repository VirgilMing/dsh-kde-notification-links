import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, readConfig, apply, createActivationHandler, name } from '../index.js';
import { NativeNotifications } from '../native-notifications.js';
const defaults={mcpUrl:'http://127.0.0.1:3000/mcp',baseUrl:'http://127.0.0.1:3080/',profileName:'',defaultBrowserDesktop:'',browserExecutable:'',maxPending:24,timeoutMs:12000,sound:true};
const configured=()=>readConfig({defaultBrowserDesktop:'firefox.desktop',browserExecutable:'/opt/firefox/firefox-bin'});
function context(systemEnabled=true){
 const handlers=new Map(),cleanup=[],warnings=[],infos=[],errors=[],routes=[];let disposedRoutes=0;
 const upstream=Object.freeze({channels:Object.freeze({system:Object.freeze({enabled:systemEnabled})})});
 const ctx={notify:{getConfig:()=>upstream,updateConfig:()=>{throw new Error('Upstream configuration is read-only.');}},
  webServer:{register:route=>{routes.push(route);return()=>{disposedRoutes++;};}},
  logger:{info:(...a)=>infos.push(a),warn:(...a)=>warnings.push(a),error:(...a)=>errors.push(a)},
  on:(event,handler)=>handlers.set(event,handler),effect:fn=>cleanup.push(fn())};
 return{ctx,handlers,cleanup,warnings,infos,errors,routes,get disposedRoutes(){return disposedRoutes;},dispose:async()=>{for(const f of [...cleanup].reverse())await f();}};
}
function activation(config=readConfig(),operation){
 const controller=new AbortController(),calls=[],failures=[],infos=[],errors=[];
 const opener={openSession:async(...args)=>{calls.push(args);if(operation)return operation(...args);return{sessionId:args[0],navigationConfirmed:true,focusConfirmed:true,reused:true,mode:'bridge'};}};
 const run=createActivationHandler({config,opener,signal:controller.signal,sendFailure:async event=>{failures.push(event);},logger:{info:(...a)=>infos.push(a),error:(...a)=>errors.push(a)}});
 return{run,controller,calls,failures,infos,errors};
}
test('public plugin identity has no private local scope',()=>assert.equal(name,'dsh-kde-notification-links'));
test('ordinary Config is callable and supplies eight portable plain defaults',()=>{
 assert.equal(typeof Config,'function');const parsed=Config({});assert.deepEqual(parsed,defaults);assert.equal(typeof parsed.profileName,'string');assert.equal(parsed.profileName.get,undefined);
});
test('ordinary Config rejects malformed scalar types and numeric bounds',()=>{
 for(const patch of [{maxPending:0},{maxPending:65},{maxPending:1.5},{timeoutMs:999},{timeoutMs:60001},{timeoutMs:12000.5},{sound:'false'},{mcpUrl:1},{profileName:2}])assert.throws(()=>Config(patch));
});
test('readConfig permits a healthy not-yet-configured installation without machine defaults',()=>{
 assert.deepEqual(readConfig(),defaults);assert.deepEqual(readConfig(Config({})),defaults);
 assert.equal(readConfig({profileName:''}).profileName,'');assert.equal(readConfig({profileName:'Work profile'}).profileName,'Work profile');
});
test('nonempty connection settings remain strictly validated before use',()=>{
 for(const patch of [{baseUrl:'https://example.com/'},{mcpUrl:'http://remote:3000/mcp'},{mcpUrl:'http://secret:password@127.0.0.1:3000/mcp'},
  {baseUrl:''},{mcpUrl:7},{profileName:2},{profileName:'bad'+String.fromCharCode(0)},{profileName:'x'.repeat(257)},
  {defaultBrowserDesktop:'../../evil.desktop'},{defaultBrowserDesktop:'firefoxXdesktop'},{defaultBrowserDesktop:1},
  {browserExecutable:'firefox'},{browserExecutable:'/tmp/browser'+String.fromCharCode(0)},{browserExecutable:1},
  {maxPending:0},{maxPending:65},{maxPending:2.5},{timeoutMs:0},{timeoutMs:60001},{sound:'yes'}])assert.throws(()=>readConfig(patch));
 assert.equal(readConfig({baseUrl:'https://localhost:3080/',defaultBrowserDesktop:'firefox.desktop',browserExecutable:'/opt/firefox/firefox-bin'}).browserExecutable,'/opt/firefox/firefox-bin');
});
test('missing required click settings produce CONFIG_REQUIRED before any opener call',async()=>{
 const h=activation();const result=await h.run({sessionId:'session-a',activationToken:'fake-token'});
 assert.equal(result.ok,false);assert.equal(result.error.code,'CONFIG_REQUIRED');assert.equal(h.calls.length,0);assert.equal(h.failures.length,1);
 assert.match(h.failures[0].message,/CONFIG_REQUIRED/);assert.match(h.failures[0].message,/defaultBrowserDesktop/);assert.match(h.failures[0].message,/browserExecutable/);
 assert.equal(h.failures[0].sessionId,undefined);
});
test('each individually missing required click setting remains gated',async()=>{
 for(const patch of [{defaultBrowserDesktop:'firefox.desktop'},{browserExecutable:'/opt/firefox/firefox-bin'}]){const h=activation(readConfig(patch));const result=await h.run({sessionId:'a'});assert.equal(result.error.code,'CONFIG_REQUIRED');assert.equal(h.calls.length,0);}
});
test('valid activation allows empty automatic profile selection and preserves cancellation/token inputs',async()=>{
 const h=activation(configured());const result=await h.run({sessionId:'target',activationToken:'fake-token'});assert.equal(result.ok,true);assert.equal(result.navigationConfirmed,true);assert.equal(result.focusConfirmed,true);
 assert.equal(h.calls.length,1);assert.equal(h.calls[0][0],'target');assert.equal(h.calls[0][1].signal,h.controller.signal);assert.equal(h.calls[0][1].activationToken,'fake-token');assert.equal(h.failures.length,0);
});
test('an already cancelled click neither validates nor opens nor notifies',async()=>{
 const h=activation();h.controller.abort();assert.equal(await h.run({sessionId:'a'}),undefined);assert.equal(h.calls.length,0);assert.equal(h.failures.length,0);
});
test('cancellation during opening suppresses failure notifications',async()=>{
 let h;h=activation(configured(),async()=>{h.controller.abort();throw new Error('cancelled');});assert.equal(await h.run({sessionId:'a'}),undefined);assert.equal(h.failures.length,0);
});
test('a focus timeout preserves already confirmed navigation in user feedback',async()=>{
 const h=activation(configured(),async()=>{throw Object.assign(new Error('focus not confirmed'),{code:'TIMEOUT',navigationConfirmed:true});});
 const result=await h.run({sessionId:'a'});assert.equal(result.error.code,'TIMEOUT');assert.equal(h.failures.length,1);assert.match(h.failures[0].title,/窗口置前失败/);assert.match(h.failures[0].message,/目标会话已切换/);
});
test('unconfigured apply stays healthy and warns without startup notifications or network',async t=>{
 const h=context();const send=t.mock.method(NativeNotifications.prototype,'send',async()=>{throw new Error('Unexpected startup notification.');});
 const fetch=t.mock.method(globalThis,'fetch',async()=>{throw new Error('Unexpected startup network request.');});
 assert.doesNotThrow(()=>apply(h.ctx,Config({})));assert.equal(send.mock.callCount(),0);assert.equal(fetch.mock.callCount(),0);assert.equal(h.cleanup.length,2);
 assert.equal(h.warnings.filter(a=>String(a[0]).includes('CONFIG_REQUIRED')).length,1);assert.equal(h.routes[0].auth,'required');assert.equal(h.routes[0].path,'/dsh-kde-notification-links/ack');
 await h.dispose();assert.equal(h.disposedRoutes,1);
});
test('upstream system ownership is never changed and duplicate delivery is skipped once',async t=>{
 const h=context(true),sent=[];t.mock.method(NativeNotifications.prototype,'send',async event=>{sent.push(event);});
 apply(h.ctx,configured());const listener=h.handlers.get('notify/send');listener({title:'test',message:'test',metadata:{sessionId:'a'}});listener({title:'test',message:'test'});
 assert.equal(sent.length,0);assert.equal(h.warnings.filter(a=>String(a[0]).includes('upstream system')).length,1);assert.equal(h.errors.length,0);await h.dispose();
});
test('single-owner event forwarding remains native-only and lifecycle cleanup is retained',async t=>{
 const h=context(false),sent=[];t.mock.method(NativeNotifications.prototype,'send',async event=>{sent.push(event);});
 apply(h.ctx,configured());h.handlers.get('notify/send')({title:'test',message:'body',metadata:{sessionId:'target'}});
 assert.deepEqual(sent,[{title:'test',message:'body',sessionId:'target'}]);assert.equal(h.warnings.length,0);await h.dispose();assert.equal(h.disposedRoutes,1);
});
