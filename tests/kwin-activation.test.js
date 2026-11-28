import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createKWinActivator } from '../kwin-activation.js';
const oldBus = process.env.DBUS_SESSION_BUS_ADDRESS; process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/test-only-no-real-bus';
after(() => { if(oldBus===undefined)delete process.env.DBUS_SESSION_BUS_ADDRESS; else process.env.DBUS_SESSION_BUS_ADDRESS=oldBus; });
const executable = process.execPath;
const one = '{11111111-1111-1111-1111-111111111111}', two = '{22222222-2222-2222-2222-222222222222}';
const bounds = {left:0,top:0,width:1280,height:900};
const request = extra => ({title:'DSH — Mozilla Firefox',tabTitle:'DSH',bounds,...extra});
const detail = (uuid,pid=70,extra={}) => ({uuid,pid,caption:'DSH — Mozilla Firefox',resourceClass:'firefox-dev',resourceName:'firefox-bin',localhost:true,type:0,hasTransientParent:false,skipTaskbar:false,x:0,y:0,width:1280,height:900,minimized:false,...extra});
const variants = data => ({type:'a{sv}',data:[Object.fromEntries(Object.entries(data).map(([k,v])=>[k,{type:typeof v==='number'?'d':typeof v==='boolean'?'b':'s',data:v}]))]});
function fixture({infos=[detail(one)],ids,readExecutable=async()=>executable,run}={}) {
 const calls=[]; const counts=new Map();
 const runCommand=async(command,args,options)=>{calls.push({command,args,options}); const method=args[6];
   if(run){const override=await run({command,args,options,method,calls}); if(override!==undefined)return override;}
   if(method==='Match')return{exitCode:0,stdout:JSON.stringify({type:'a(sssida{sv})',data:[(ids??infos.map(i=>'0_'+i.uuid)).map(id=>[id,'page caption','',100,0.8,{'icon-data':{type:'ay',data:[1,2]}}])]}),stderr:''};
   if(method==='getWindowInfo'){const uuid=args.at(-1); const count=counts.get(uuid)??0;counts.set(uuid,count+1);const source=infos.find(i=>i.uuid.toLowerCase()===uuid.toLowerCase());const data=typeof source?.next==='function'?source.next(count):source;return{exitCode:0,stdout:JSON.stringify(variants(data??{})),stderr:''};}
   if(method==='Run')return{exitCode:0,stdout:'',stderr:''}; throw new Error('Unexpected command');
 };
 return {calls,activate:createKWinActivator({browserExecutable:executable,runCommand,readExecutable})};
}
const runs = h => h.calls.filter(call=>call.args[6]==='Run');
test('uses typed busctl JSON, verifies PID/executable, and sends only returned ActivateAction ID', async()=>{
 const h=fixture();const r=await h.activate(request());assert.deepEqual(r,{method:'kwin-runner',windowUuid:one,pid:70,activationRequested:true});
 assert.equal(h.calls[0].command,'busctl');assert.ok(h.calls[0].args.includes('--json=short'));assert.equal(h.calls[0].args.at(-1),'Firefox');
 assert.deepEqual(runs(h)[0].args.slice(-3),['ss','0_'+one,'']);assert.ok(h.calls.every(c=>c.options.signal instanceof AbortSignal));
});
test('accepts the unsigned category signature without depending on icon-data', async()=>{
 const h=fixture({run:({method})=>method==='Match'?{exitCode:0,stdout:JSON.stringify({type:'a(sssuda{sv})',data:[[['0_'+one,'x','',100,0.7,{}]]]}),stderr:''}:undefined});
 assert.equal((await h.activate(request())).pid,70);
});
test('never turns close, minimize, malformed or unreturned IDs into activation', async()=>{
 for(const id of ['1_'+one,'2_'+one,'0_not-a-uuid','0_'+one+';evil']){const h=fixture({ids:[id]});await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_NOT_FOUND'});assert.equal(runs(h).length,0);}
});
test('deduplicates repeated matches for one compositor UUID', async()=>{const h=fixture({ids:['0_'+one,'0_'+one]});await h.activate(request());assert.equal(runs(h).length,1);});
test('exact executable ownership excludes a stable Firefox or unrelated process', async()=>{
 const h=fixture({readExecutable:async()=>'/different/firefox-bin'});await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_NOT_FOUND'});assert.equal(runs(h).length,0);
});
test('rejects deleted executable links instead of guessing process identity', async()=>{
 const h=fixture({readExecutable:async()=>executable+' (deleted)'});await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_NOT_FOUND'});assert.equal(runs(h).length,0);
});
test('multiple owned windows require both caption and geometry to identify exactly one', async()=>{
 const h=fixture({infos:[detail(one),detail(two,71,{caption:'Other — Mozilla Firefox',x:1400})]});assert.equal((await h.activate(request())).windowUuid,one);
});
test('ambiguous overlapping windows cannot be activated', async()=>{
 const h=fixture({infos:[detail(one),detail(two,71)]});await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_AMBIGUOUS'});assert.equal(runs(h).length,0);
});
test('multiple-window geometry alone cannot silently select another tab/window', async()=>{
 const h=fixture({infos:[detail(one,70,{caption:'Other'}),detail(two,71,{caption:'Other',x:1400})]});
 await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_AMBIGUOUS'});assert.equal(runs(h).length,0);
});
test('a single owned window can tolerate a transient caption update when its geometry matches', async()=>{
 const h=fixture({infos:[detail(one,70,{caption:'DSH loading — Mozilla Firefox'})]});assert.equal((await h.activate(request())).windowUuid,one);
});
test('minimized candidates use the compositor ActivateAction, not a minimize toggle', async()=>{
 const h=fixture({infos:[detail(one,70,{minimized:true})]});await h.activate(request());assert.equal(runs(h)[0].args.at(-2),'0_'+one);
});
test('invalid, transient, remote or non-Firefox window metadata is rejected', async()=>{
 for(const change of [{pid:0},{resourceClass:'konsole'},{localhost:false},{type:2},{hasTransientParent:true},{skipTaskbar:true},{width:NaN}]){const h=fixture({infos:[detail(one,70,change)]});await assert.rejects(h.activate(request()),{code:'KWIN_WINDOW_NOT_FOUND'});assert.equal(runs(h).length,0);}
});
test('the UUID and process are rechecked immediately before Run', async()=>{
 const i=detail(one);i.next=count=>count===0?detail(one):detail(one,90);const h=fixture({infos:[i]});await assert.rejects(h.activate(request()),{code:'KWIN_TARGET_CHANGED'});assert.equal(runs(h).length,0);
});
test('a process disappearing or changing executable between checks is not activated', async()=>{
 let n=0;const h=fixture({readExecutable:async()=>++n===1?executable:'/elsewhere/firefox-bin'});await assert.rejects(h.activate(request()),{code:'KWIN_TARGET_CHANGED'});assert.equal(runs(h).length,0);
});
test('a KWin lookup or JSON failure does not fall through to Run', async()=>{
 for(const result of [{exitCode:1,stdout:'',stderr:'denied'},{exitCode:0,stdout:'not-json',stderr:''},{exitCode:0,stdout:'{}',stderr:''}]){const h=fixture({run:()=>result});await assert.rejects(h.activate(request()),e=>e.code.startsWith('KWIN_'));assert.equal(runs(h).length,0);}
});
test('Run failure is reported as a request failure, not focus success', async()=>{const h=fixture({run:({method})=>method==='Run'?{exitCode:1,stdout:'',stderr:'gone'}:undefined});await assert.rejects(h.activate(request()),{code:'KWIN_COMMAND_FAILED'});});
test('page-controlled title never becomes a KRunner query or shell input', async()=>{
 const h=fixture();await h.activate(request({title:'Firefox close; $(bad)',tabTitle:'untrusted'}));assert.equal(h.calls[0].args.at(-1),'Firefox');assert.equal(runs(h).length,1);
});
test('abort and overall timeout prevent a delayed match from causing Run', async()=>{
 const h=fixture({run:()=>new Promise(()=>{})});await assert.rejects(h.activate(request({timeoutMs:15})),{code:'TIMEOUT'});assert.equal(runs(h).length,0);
 const c=new AbortController();c.abort();await assert.rejects(fixture().activate(request({signal:c.signal})),{code:'ABORTED'});
});
test('bad target facts or browser paths fail before invoking a command', async()=>{
 assert.throws(()=>createKWinActivator({browserExecutable:'firefox'}),{code:'KWIN_INVALID_INPUT'});
 const h=fixture();for(const extra of [{bounds:null},{bounds:{...bounds,width:-1}},{timeoutMs:0},{title:1}])await assert.rejects(h.activate(request(extra)),{code:'KWIN_INVALID_INPUT'});assert.equal(h.calls.length,0);
});
test('wall-clock deadline is rechecked before a later command even before the timer callback runs', async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const h=fixture({run:({method})=>{if(method==='Match')now+=100;}});
 await assert.rejects(h.activate(request({timeoutMs:50})),{code:'TIMEOUT'});assert.equal(runs(h).length,0);
});
