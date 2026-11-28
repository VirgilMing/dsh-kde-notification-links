import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserOpener } from '../browser-opener.js';
function harness({activate,neverFocused=false,delayedFocus=false,changedTarget=false,timeoutMs=1500}={}){
 let focused=false,activated=false,observations=0,closed=0;const calls=[],nativeCalls=[];
 const response=value=>({structuredContent:value,content:[],isError:false});
 const tab={id:68,index:2,url:'http://127.0.0.1:3080/',title:'Target session',active:true};
 const win={id:1,state:'normal',title:'DSH — Firefox',left:0,top:0,width:2560,height:1440,tabs:[tab]};
 const client={close:async()=>{closed++;},callTool:async({name,arguments:args})=>{
  calls.push(name);
  if(name==='profiles_list'){if(activated){observations++;if(!neverFocused&&(!delayedFocus||observations>=2))focused=true;}const rows=changedTarget&&calls.includes('content_execute_script')?[]:[{...tab}];return response({profiles:[{profile_id:1,name:'example-profile',windows:[{...win,focused,tabs:rows}]}]});}
  if(name==='content_execute_script'){const r=JSON.parse(args.code.match(/const request = (.*);/)[1]);return response({result:JSON.stringify({type:'dsh-kde-open-session-result',requestId:r.requestId,sessionId:r.sessionId,ok:true})});}
  return response({result:'ok'});
 }};
 const activateWindow=async request=>{nativeCalls.push(request);calls.push('native-activate');activated=true;if(activate)return activate(request);return{method:'kwin-runner',activationRequested:true,windowUuid:'window-uuid',pid:123};};
 const opener=createBrowserOpener({profileName:'example-profile',timeoutMs,connect:async()=>client,activateWindow});
 return{opener,calls,nativeCalls,get closed(){return closed;},get observations(){return observations;}};
}
test('native compositor activation runs after session ACK and focus is independently observed',async()=>{
 const h=harness();try{const opened=await h.opener.openSession('target',{activationToken:'fake-token'});assert.equal(opened.navigationConfirmed,true);assert.equal(opened.focusConfirmed,true);assert.equal(opened.focusMethod,'kwin-runner');
 assert.ok(h.calls.indexOf('content_execute_script')<h.calls.indexOf('native-activate'));assert.equal(h.nativeCalls.length,1);assert.equal(h.nativeCalls[0].activationToken,'fake-token');assert.deepEqual(h.nativeCalls[0].bounds,{left:0,top:0,width:2560,height:1440});assert.equal(h.closed,1);
 }finally{await h.opener.dispose();}
});
test('a refused compositor activation does not masquerade as a navigation failure',async()=>{
 const h=harness({activate:async()=>{throw new Error('window identity mismatch');}});try{await assert.rejects(h.opener.openSession('target'),e=>e.code==='WINDOW_ACTIVATION_FAILED'&&e.navigationConfirmed===true&&/identity/.test(e.message));assert.equal(h.closed,1);}finally{await h.opener.dispose();}
});
test('changed targets never reach the native activation interface',async()=>{
 const h=harness({changedTarget:true});try{await assert.rejects(h.opener.openSession('target'),{code:'WINDOW_ACTIVATION_FAILED'});assert.equal(h.nativeCalls.length,0);assert.equal(h.calls.includes('tabs_create'),false);}finally{await h.opener.dispose();}
});
test('Run success alone is insufficient if the browser never reports focus',async()=>{
 const h=harness({neverFocused:true});try{await assert.rejects(h.opener.openSession('target'),e=>e.code==='WINDOW_FOCUS_UNCONFIRMED'&&e.navigationConfirmed===true);assert.equal(h.nativeCalls.length,1);assert.equal(h.closed,1);}finally{await h.opener.dispose();}
});
test('short observation retries do not issue repeated compositor activation requests',async()=>{
 const h=harness({delayedFocus:true});try{const opened=await h.opener.openSession('target');assert.equal(opened.focusConfirmed,true);assert.equal(h.nativeCalls.length,1);assert.equal(h.observations,2);}finally{await h.opener.dispose();}
});
test('overall timeout preserves already confirmed navigation when native activation stalls',async()=>{
 const h=harness({timeoutMs:400,activate:()=>new Promise(()=>{})});
 try{await assert.rejects(h.opener.openSession('target'),e=>e.code==='TIMEOUT'&&e.navigationConfirmed===true);assert.equal(h.nativeCalls.length,1);assert.equal(h.closed,1);}
 finally{await h.opener.dispose();}
});
