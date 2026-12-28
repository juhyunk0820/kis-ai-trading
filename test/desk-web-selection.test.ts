import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {integratedTabs,selectFocus,type Focus} from '../web/desk-core.js';
import {deskRows} from '../web/desk-model.js';
import * as deskCore from '../web/desk-model.js';

const script=(file:string)=>readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const empty=()=>'';

test('웹과 Windows 미리보기가 모의 오너 공통 메뉴의 구매력 조회 버튼으로 안내한다',()=>{
  const read=(name:string)=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
  const group=integratedTabs(true,'paper').find(([,tabs])=>tabs.includes('checks'))?.[0];
  assert.equal(group,'운영 관리');
  assert.ok(!integratedTabs(false,'paper').some(([,tabs])=>tabs.includes('checks')));
  for(const [view,button] of [['web/strategy.js','web/automation.js'],['desktop/src/StrategySettings.tsx','desktop/src/UnifiedDesk.tsx']]){
    assert.ok(read(view).includes(group+' → 운영 점검 → 미국 구매력 조회'));
    assert.ok(read(view).includes('당일 조회와 다음 개장 미리보기의 거래일이 다릅니다'));
    assert.ok(read(button).includes('미국 구매력 조회'));
  }
});

test('주문 대조는 접수번호 없는 KIS 전송 건에만 오너에게 안내한다', () => {
  const app = script('app.js');
  const modal = app.slice(app.indexOf('if (kind === "order") {'), app.indexOf('if (kind === "candidate") {'));
  const render = (status:string, mode='paper', canManageStrategy=true, receipt=false) => {
    let result = '';
    runInNewContext(modal, {
      deskCore, kind:'order', id:'test', s:{mode,canManageStrategy}, rec:{status,receipt,side:'buy'},
      states:{}, row:empty, marketName:String, fmt:String, note:String, input:String, password:empty,
      form:(key:string, fields:string)=>key+fields,
      dialog:(_:string, html:string)=>{result=html;}, lineageView:{section:empty,fill:empty}
    });
    return result;
  };
  for (const mode of ['paper','live']) {
    for (const status of ['sending','uncertain']) {
      assert.match(render(status, mode), /증권사.*원주문.*확인.*reconcileKIS 원주문번호/);
      assert.doesNotMatch(render(status, mode, false), /reconcile/);
      assert.doesNotMatch(render(status, mode, true, true), /reconcile/);
      assert.doesNotMatch(render(status, 'fixture'), /reconcile/);
    }
  }
  assert.match(render('sending'), /응답을 먼저 기다/);
  assert.match(render('unknown','paper',true,true), /최종 상태/);
  for (const state of ['unknown','submitting','open','partial','filled','cancelled','not_sent','rejected'])
    assert.doesNotMatch(render(state), /reconcile/);
});

function desk(){
  const orders=Array.from({length:15},(_,i)=>({
    id:'o'+i,market:'KR',symbol:'005930',tradingDate:'2026-12-03',side:'buy',name:'삼성전자',
    origin:i===14?'owner_chat':'strategy',source:i===14?null:'preopen',orderClass:i===14?'directed':'autonomous',
    status:'partial',filled:i+1,quantity:20,receipt:true
  }));
  const snapshot={orders,holdings:[],quotes:[],automation:{markets:[{market:'KR',day:'2026-12-03',phase:'정규장'}]}};
  const listeners:Record<string,(e:unknown)=>void>={};
  const elements:Record<string,{innerHTML:string;contains:()=>boolean}>={};
  function byId(id:string){return elements[id]??={innerHTML:'',contains:()=>false};}
  const ctx={
    page:'home',snapshot,deskFocus:null as Focus|null,deskHistory:[] as unknown[],deskCore:{deskRows},
    document:{addEventListener(k:string,fn:typeof listeners[string]){listeners[k]=fn;}},
    byId,window:{scrollTo:empty},scrollY:0,matchMedia:()=>({matches:false}),
    titles:{home:'운용 데스크'},modes:{},note:String,go:empty,fmt:String,esc:String,clock:String,
    marketName:String,detailButton:empty,legacyAutomationSummary:empty,
    setDeskFocus(f:Focus){ctx.deskFocus=selectFocus(ctx.deskFocus,f);},
    navigate(page:string){ctx.page=page;ui.pageChanged();ui.draw(snapshot);},
    drawData(){ui.draw(snapshot);}
  };
  const ui=runInNewContext(script('desk.js')+'\nunified',ctx);
  ui.draw(snapshot);
  const select=(key:string)=>listeners.click({target:{closest:()=>({dataset:{desk:key}})}});
  return {select,focus:()=>ctx.deskFocus,html:()=>byId('deskMain').innerHTML,home(){
    ctx.deskHistory=[];ctx.navigate('home');
  }};
}

test('거래 일지에서 고른 주문이 이전 종목 행·출처 필터·표시 한도보다 우선한다',()=>{
  for(const order of ['o13','o14']){
    const d=desk();
    d.select('filter:장전 AI');
    d.select('row:order:o1');
    d.select('order');
    d.select('record:'+order);
    d.home();
    assert.equal(d.focus()?.orderId,order);
    assert.match(d.html(),new RegExp('class="ds-line selected" data-desk="row:order:'+order+'"'));
    assert.match(d.html(),order==='o14'?/누적 체결<\/span><strong>15주/:/누적 체결<\/span><strong>14주/);
  }
});

test('맥락 이동 화살표로 복귀하면 원래 선택 행과 필터를 복원한다',()=>{
  const d=desk();
  d.select('filter:장전 AI');
  d.select('row:order:o1');
  d.select('order');
  d.select('record:o14');
  d.select('back');
  assert.equal(d.focus()?.orderId,'o1');
  assert.match(d.html(),/class="ds-line selected" data-desk="row:order:o1"/);
  assert.doesNotMatch(d.html(),/data-desk="row:order:o14"/);
});

function watchlist(){
  const listeners:Record<string,(e:unknown)=>void>={};
  const root={hidden:false,innerHTML:'',addEventListener(k:string,fn:typeof listeners[string]){listeners[k]=fn;}};
  const reads:PromiseWithResolvers<unknown>[]=[],writes:PromiseWithResolvers<unknown>[]=[];
  const view=runInNewContext(script('watchlist.js')+'\nwatchlistView',{
    document:{getElementById:()=>root},marketView:{refresh:empty},esc:String,note:String,
    request(path:string,body?:unknown){
      assert.equal(path,'/api/watchlist');
      const task=Promise.withResolvers<unknown>();
      (body?writes:reads).push(task);
      return task.promise;
    }
  });
  const remove=(symbol:string)=>listeners.click({target:{closest:()=>({dataset:{watchRemove:symbol}})}});
  const reply=async(index:number,...symbols:string[])=>{
    reads[index].resolve({items:symbols.map(symbol=>({symbol,name:symbol,market:'KR',alerts:[],signals:[]})),limit:10});
    await tick();
  };
  return {view,remove,reply,reads,writes,root};
}

test('관심종목 두 건 연속 삭제 후 늦게 온 첫 조회가 두 번째 삭제를 되돌리지 않는다',async()=>{
  const {view,remove,reply,reads,writes,root}=watchlist();
  view.open();
  await reply(0,'005930','000660');
  remove('005930');
  remove('000660');
  writes[0].resolve({});
  await tick();
  writes[1].resolve({});
  await tick();
  assert.equal(reads.length,3);
  await reply(2);
  await reply(1,'000660');
  assert.match(root.innerHTML,/담긴 종목이 없습니다/);
  assert.equal(view.has('KR','000660'),false);
  assert.equal(view.has('KR','005930'),false);
});

test('관심종목에서 로그아웃하면 이전 조회와 삭제 응답을 새 세션에 반영하지 않는다',async()=>{
  const {view,remove,reply,reads,writes,root}=watchlist();
  view.open();
  remove('005930');
  view.reset();
  view.open();
  await reply(1,'000660');
  writes[0].resolve({});
  await reply(0,'005930');
  assert.equal(reads.length,2);
  assert.match(root.innerHTML,/000660/);
  assert.doesNotMatch(root.innerHTML,/005930/);
  assert.equal(view.has('KR','000660'),true);
});
