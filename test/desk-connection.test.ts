import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Run the actual browser session and confirmation code with deterministic sockets and HTTP.
// No network, cookies, real credentials or order API are involved.
const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const connection=source.slice(source.indexOf('let session ='),source.indexOf('function setDeskFocus('));
const actions=source.slice(source.indexOf('async function submitAction('),source.indexOf('document.addEventListener("submit", submitAction)'));
function browser(){
  const noop=()=>{};
  const buttons={disabled:false};
  const nodes=new Map<string,ReturnType<typeof node>>();
  function node(){
    return {dataset:{},textContent:'',open:false,close(){this.open=false;},replaceChildren:noop,
      querySelectorAll:()=>[],querySelector:()=>buttons};
  }
  function byId(id:string){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id)!;}
  const data={mode:'paper',canManageStrategy:true,running:true,halted:false,settingsVersion:'5'};
  let snapshot=async()=>({...data});
  let control=async()=>({ok:true});
  let now=100_000;
  const posts:string[]=[];
  const resets:string[]=[];
  const modules=Object.fromEntries(['strategyEditor','labView','signalsView','recommendView','watchlistView','gurusView',
    'disclosuresView','aiOpsView','evaluationView','calendarView','marketView','archiveView','chatView','axDock']
    .map(name=>[name,{reset:()=>resets.push(name)}]));
  const ctx={
    ...modules, AbortController, localStorage:{removeItem:noop},sessionStorage:{removeItem:noop},
    setTimeout:noop,clearTimeout:noop,clearInterval:noop,Date:{now:()=>now},navigator:{onLine:true},
    byId,location:{protocol:'http:',host:'test'},drawData:noop,drawMenu:noop,drawActions:noop,
    unified:{reset:noop,disconnected:noop,received:noop},FormData:class { *[Symbol.iterator](){} },
    WebSocket:class { static OPEN=1;readyState=1;close(){this.readyState=3;}},
    async fetch(path:string,init:{body?:string}){
      if(init.body)posts.push(path);
      const body=path==='/api/snapshot'?await snapshot():await control();
      return {ok:true,json:async()=>body};
    }
  };
  const api=runInNewContext(connection+'\n'+actions+[
    'session="test-session";',
    '({refresh,request,deskCanApprove,connect:()=>{connect(epoch);return ws;},',
    ' submit:(form,id,expectedVersion)=>{dialogContext={id,expectedVersion};',
    '  return submitAction({preventDefault(){},target:{closest:()=>form}});}})'
  ].join('\n'),ctx);
  function connect(){
    const ws=api.connect();
    return {accept:()=>ws.onmessage({data:'{"type":"changed"}'}),disconnect:()=>ws.onclose({code:1006})};
  }
  const submit=(id:string,form='control',expected='5')=>api.submit(
    {dataset:{form},querySelector:()=>({disabled:false})},id,expected);
  return {api,connect,submit,data,posts,resets,feedback:byId('feedback'),
    snapshot:(read:typeof snapshot)=>{snapshot=read;},control:(send:typeof control)=>{control=send;},
    advance:()=>{now+=60000;}};
}

test('작업 상태가 지연되면 수신 중에도 재개를 보류한다',async()=>{
  const b=browser();
  b.connect().accept();
  b.snapshot(async()=>({...b.data,automation:{workerDelayed:true}}));
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),false);
  await b.submit('resume');
  assert.deepEqual(b.posts,[]);
  b.snapshot(async()=>({...b.data,automation:{workerDelayed:false}}));
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),true);
});

test('새 구독 인증과 이후 스냅샷을 모두 확인해야 승인할 수 있다',async()=>{
  const b=browser(),first=b.connect();
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),false);
  first.accept();
  assert.equal(b.api.deskCanApprove(),false);
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),true);
  const deferred=Promise.withResolvers<typeof b.data>();
  b.snapshot(()=>deferred.promise);
  const late=b.api.refresh();
  await first.disconnect();
  assert.equal(b.api.deskCanApprove(),false);
  const second=b.connect();
  second.accept();
  deferred.resolve({...b.data});
  await late;
  assert.equal(b.api.deskCanApprove(),false);
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),true);
  await first.disconnect();
  assert.equal(b.api.deskCanApprove(),true);
  b.advance();
  assert.equal(b.api.deskCanApprove(),false);
  b.snapshot(async()=>{throw Error('unavailable');});
  await b.api.refresh();
  assert.equal(b.api.deskCanApprove(),false);
});

test('끊긴 동안 승인·재개는 막고 정지 요청만 한 번 전송해 결과가 불확실함을 표시한다',async()=>{
  const b=browser(),socket=b.connect();
  socket.accept();
  await b.api.refresh();
  await socket.disconnect();
  await b.api.refresh();
  for(const key of ['resume','unhalt'])await b.submit(key);
  for(const form of ['mandate','autolive','proposal-accept','enable','approve','reconcile'])await b.submit('id',form);
  await assert.rejects(b.api.request('/api/strategies/14/adoption',{}),/실시간/);
  await assert.rejects(b.api.request('/api/strategy/KR',{}),/실시간/);
  assert.deepEqual(b.posts,[]);
  b.data.running=false;
  await b.submit('pause');
  assert.match(b.feedback.textContent,/정지 여부 확인 대기/);
  b.control(async()=>{throw Error('lost response');});
  await b.submit('halt');
  assert.match(b.feedback.textContent,/정지 결과를 확인하지 못했습니다/);
  assert.deepEqual(b.posts,['/api/control','/api/control']);
});

test('시그널 기본·수정 채택은 최신 연결에서만 허용하고 거절은 가능하다',async()=>{
  const b=browser(),path='/api/signals/14';
  const adopt={decision:'adopt'};
  const edited={...adopt,quantity:4,price:120};
  const first=b.connect();
  first.accept();
  await b.api.refresh();
  await first.disconnect();
  await assert.rejects(b.api.request(path,adopt),/실시간/);
  await assert.rejects(b.api.request(path,edited),/실시간/);
  assert.deepEqual(b.posts,[]);
  await b.api.request(path,{decision:'reject',reason:'other'});
  b.connect().accept();
  await assert.rejects(b.api.request(path,edited),/실시간/);
  await b.api.refresh();
  await b.api.request(path,edited);
  b.advance();
  await assert.rejects(b.api.request(path,adopt),/실시간/);
  assert.deepEqual(b.posts,[path,path]);
});

test('확인한 설정과 다른 상태로 재개하지 않으며 정지 결과는 새 스냅샷에서 검증한다',async()=>{
  const b=browser();
  b.connect().accept();
  await b.api.refresh();
  await b.submit('resume','control','4');
  assert.deepEqual(b.posts,[]);
  await b.submit('halt');
  assert.match(b.feedback.textContent,/정지 여부 확인 대기/);
  b.control(async()=>{b.data.halted=true;return {ok:true};});
  await b.submit('halt');
  assert.match(b.feedback.textContent,/비상 정지 상태를 확인했습니다/);
});

test('권한 또는 계좌 모드가 바뀌면 상세·초안·관심종목을 지우고 다시 인증한다',async()=>{
  for(const change of [{canManageStrategy:false},{mode:'live'}]){
    const b=browser();
    b.connect().accept();
    await b.api.refresh();
    Object.assign(b.data,change);
    await b.api.refresh();
    assert.equal(b.api.deskCanApprove(),false);
    assert.match(b.feedback.textContent,/다시 로그인/);
    for(const name of ['marketView','chatView','watchlistView','axDock'])assert.ok(b.resets.includes(name));
    await b.submit('halt');
    assert.deepEqual(b.posts,[]);
  }
});
