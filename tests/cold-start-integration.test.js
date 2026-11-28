import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserOpener } from '../browser-opener.js';
import { NavigationAcknowledgements } from '../acknowledgements.js';
test('cold startup receipt may arrive before profiles discovery without invalidating first-tab navigation', async () => {
  const store = new NavigationAcknowledgements(); let handle, connected = false, selected = 'restored-old-session', closed = false; const tools=[];
  const result = value => ({structuredContent:value,content:[]});
  const client = { close:async()=>{closed=true;}, callTool:async({name,arguments:args})=>{
    tools.push(name);
    if(name==='profiles_list') return result({profiles:connected?[{profile_id:7,name:'example-profile',windows:[{id:2,state:'normal',tabs:[{id:30,index:0,url:'http://127.0.0.1:3080/',incognito:false}]}]}]:[]});
    if(name==='content_execute_script'){
      const request=JSON.parse(args.code.match(/const request = (.*);/)[1]);
      const probe=store.receive(new Request('http://127.0.0.1:3080/dsh-kde-notification-links/ack?token='+request.navigationToken));
      assert.equal(probe.status,200,'same activation remains live until caller completion'); selected=request.sessionId;
      return result({result:JSON.stringify({type:'dsh-kde-open-session-result',requestId:request.requestId,sessionId:request.sessionId,selectedSessionId:selected,activePanelId:null,ok:true})});
    }
    if(name==='tabs_switch'||name==='focus_window') return result({result:'ok'});
    throw new Error('Unexpected browser mutation: '+name);
  }};
  const opener=createBrowserOpener({timeoutMs:2000,profileName:'example-profile',defaultBrowserDesktop:'Firefox.desktop',connect:async()=>client,
    createAcknowledgement:(sessionId,options)=>(handle=store.create(sessionId,options)),
    runCommand:async(command,args)=>{
      if(command==='xdg-settings')return{exitCode:0,stdout:'Firefox.desktop\n',stderr:''};
      if(command==='pgrep')return{exitCode:1,stdout:'',stderr:''};
      if(command==='xdg-open'){
        const target=new URL(args[0]); const ack=new URL('http://127.0.0.1:3080/dsh-kde-notification-links/ack');
        ack.searchParams.set('token',target.searchParams.get('dsh-kde-activation'));
        ack.searchParams.set('state',JSON.stringify({ok:true,sessionId:'cold-target',selectedSessionId:'cold-target',activePanelId:null}));
        assert.equal(store.receive(new Request(ack)).status,200); connected=true; return{exitCode:0,stdout:'',stderr:''};
      } throw new Error('Unexpected command: '+command);
    }});
  try { const opened=await opener.openSession('cold-target'); assert.equal(opened.navigationConfirmed,true); assert.equal(opened.launchedBrowser,true); assert.equal(opened.reused,false);
    assert.equal(selected,'cold-target'); assert.equal(closed,true); assert.equal(tools.includes('tabs_create'),false); assert.equal(tools.includes('navigation_go_to_url'),false);
    assert.equal(store.receive(new Request('http://127.0.0.1:3080/dsh-kde-notification-links/ack?token='+handle.token)).status,404);
  } finally { await opener.dispose(); store.dispose(); }
});
