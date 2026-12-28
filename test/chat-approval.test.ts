import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

// Exercise both real handlers with a disconnected feed and a recording HTTP transport.
for(const windows of [false,true]){
  const source=readFileSync(new URL(windows?'../desktop/src/ChatView.tsx':'../web/chat.js',import.meta.url),'utf8');
  const fn=source.slice(source.indexOf('async function act('),source.indexOf(windows?'const sendDisabled=':'function show('));
  const handler=windows?stripTypeScriptTypes(fn):fn;
  async function attempt(card:Record<string,unknown>,ready=false,operation='confirm',owner=true){
    const noop=()=>{};
    const calls:unknown[][]=[];
    const turns=[{id:'7',action:{id:'7',status:'pending',title:'비상 정지',...card}}];
    const act=runInNewContext(handler+'\nact',{
      owner,turns,ready,approvalWait:'wait',deskCanApprove:()=>ready,loading:false,sending:false,
      actionBusy:'',generation:0,current:'thread',readVersion:0,err:noop,drawTurns:noop,currentRequest:()=>false,
      lock:{current:false},mounted:{current:false},navigation:{current:1},session:{},selected:{},selections:new Map(),
      passwords:windows?{'7':'test'}:new Map([['7','test']]),setPasswords:noop,setBusy:noop,setError:noop,
      request:async(...args:unknown[])=>{calls.push(args);}
    });
    await act('7',operation);
    return calls;
  }
  test((windows?'Windows':'Web')+' AX permits only a pending single stop card without a verified feed',async()=>{
    for(const stopControl of ['halt','pause']){
      const calls=await attempt({stopControl});
      assert.equal(calls.length,1);
      assert.equal(calls[0][windows?1:0],'/api/chat-actions/7/confirm');
      assert.equal(JSON.stringify(calls[0].at(-1)),'{"selected":[]}');
      assert.equal((await attempt({stopControl},false,'confirm',false)).length,0);
    }
    for(const card of [{},{stopControl:'resume'},{stopControl:'unhalt'},{stopControl:'order'},
      {stopControl:'halt',items:[{}]},{stopControl:'halt',passwordRequired:true},
      {stopControl:'pause',status:'expired'},{stopControl:'pause',id:'8'}]){
      assert.equal((await attempt(card)).length,0,JSON.stringify(card));
    }
    assert.equal((await attempt({},false,'cancel')).length,1);
    assert.equal((await attempt({},true)).length,1);
  });
}
