import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../web/ontology.js',import.meta.url),'utf8');
function harness(){
  const snapshot={mode:'paper',canManageStrategy:true};
  const page={markup:'',textContent:'',open:false,epoch:1,dialogContext:null,snapshot,
    close(){this.open=false;},replaceChildren(){this.markup='';}};
  const calls:string[]=[];
  const asks:unknown[]=[];
  let now=Date.now();
  let handler:(e:unknown)=>Promise<void>;
  let answer:unknown;
  const context=Object.assign(page,{
    URLSearchParams,esc:(x:unknown)=>String(x).replaceAll('<','&lt;'),
    Date:class extends Date{static now(){return now;}},
    chatView:{askDecision:(x:unknown)=>asks.push(x)},
    document:{addEventListener:(event:string,fn:typeof handler)=>{if(event==='click')handler=fn;}},
    byId:()=>page,
    dialog:(_title:string,html:string,ctx:null)=>{page.markup=html;page.textContent='';page.dialogContext=ctx;page.open=true;},
    request:(url:string)=>{calls.push(url);return answer;}
  });
  const ui=runInNewContext(script+'\nontologyView',context);
  return {ui,page,snapshot,calls,asks,advance:()=>{now+=30001;},reply:(data:unknown)=>{answer=data;},
    click:(onto:string,oref?:string)=>handler({target:{closest:()=>({dataset:{onto,oref}})}})};
}

test('judgment history stays private on owner change and rejects stale responses',async()=>{
  const h=harness();
  assert.equal(h.ui.home({...h.snapshot,mode:'live'}),'');
  h.snapshot.canManageStrategy=false;
  await h.ui.open();
  assert.equal(h.calls.length,0);
  h.snapshot.canManageStrategy=true;
  const pending=Promise.withResolvers<unknown>();
  h.reply(pending.promise);
  const query=h.ui.open({market:'US'});
  h.page.epoch++;
  pending.resolve({market:'US',day:'2026-12-28',entries:[{name:'stale'}],days:[]});
  await query;
  assert.doesNotMatch(h.page.markup,/stale/);
});

test('filtered decisions distinguish missing evidence, cumulative fills and an edition linked to the selected decision',async()=>{
  const h=harness(),ref='decision:plan-US-2026-12-28:S1';
  h.reply({market:'US',day:'2026-12-28',days:[],entries:[{name:'<X>',symbol:'ABC',ref,kind:'buy'}]});
  await h.ui.open({market:'US',day:'2026-12-28',symbol:'ABC'});
  assert.match(h.calls[0]!,/symbol=ABC/);
  assert.match(h.page.markup,/&lt;X>/);
  h.reply({ref,market:'US',day:'2026-12-28',symbol:'ABC',delivery:'verified',kind:'buy',otherSources:[],outcomeAsOf:'2026-12-28T17:01:00Z',
    documents:[{title:'news',edition:'edition:111',path:'news[0]'}],
    execution:{status:'partial',quantity:4,filled:2,checks:[],observations:[{filled:2},{filled:1}]}});
  await h.click('pick',ref);
  assert.match(h.page.markup,/부분 체결/);
  assert.match(h.page.markup,/누적 2주/);
  assert.doesNotMatch(h.page.markup,/누적 3주/);
  assert.match(h.page.markup,/미확인/);
  h.reply({ref:'edition:111',title:'Evidence',mentions:[]});
  await h.click('edition','edition:111');
  assert.equal(new URL(h.calls[2]!,'http://localhost').searchParams.get('decision'),ref);
  assert.match(h.page.markup,/Evidence/);
});

const ref='decision:plan-US-2026-12-28:S1', at='2026-12-28T17:01:00Z', later='2026-12-28T17:03:00Z';
const decision={ref,market:'US',day:'2026-12-28',symbol:'ABC',side:'buy',kind:'buy',candidateId:'c1',
  outcomeAsOf:at,documents:[],delivery:'verified',reason:'판단 원본',otherSources:[],
  execution:{order:'order:o1',status:'partial',filled:2,quantity:4,checks:[],observations:[]}};
const order={market:'US',tradingDate:decision.day,symbol:'ABC',side:'buy',id:'o1',candidateId:'c1',
  origin:'strategy',source:'preopen',updatedAt:later};

test('과거 판단에는 같은 주문의 이후 갱신만 알리고 명시적으로 최신 시점으로 전환한다',async()=>{
  const h=harness();
  h.reply(decision);
  await h.ui.decision(ref,at);
  const params=new URL(h.calls[0]!,'https://example.test').searchParams;
  assert.equal(params.get('ref'),ref);
  assert.equal(params.get('outcomeAsOf'),at);
  const initial=h.page.markup;
  assert.match(initial,/부분 체결/);
  for(const patch of [{updatedAt:at},{id:'o2'},{candidateId:'c2'},{source:'adopted'},{market:'KR'},{side:'sell'}]){
    await h.ui.received({...h.snapshot,orders:[{...order,...patch}]});
    assert.equal(h.page.textContent,'');
  }
  await h.ui.received({...h.snapshot,orders:[order]});
  assert.match(h.page.textContent,/이후 주문 기록 있음/);
  assert.equal(h.page.markup,initial);
  assert.equal(h.calls.length,1);
  h.reply({...decision,outcomeAsOf:later,execution:{...decision.execution,status:'filled',filled:4}});
  await h.click('now');
  assert.equal(new URL(h.calls[1]!,'https://example.test').searchParams.get('outcomeAsOf'),null);
  assert.match(h.page.markup,/누적 체결<\/dt><dd>4주/);
  assert.equal(h.page.textContent,'');
  await h.click('ask',ref);
  assert.deepEqual(JSON.parse(JSON.stringify(h.asks)),[{market:'US',symbol:'ABC',day:decision.day,decision:ref,asOf:later}]);
});

test('판단 참조·기준시각 불일치 시 다른 회차로 넘어가지 않고 AX도 열지 않는다',async()=>{
  const h=harness();
  for(const patch of [{ref:ref+'2'},{market:'KR'},{day:'2026-12-27'},{outcomeAsOf:later},{delivery:'mismatch'}]){
    h.reply({...decision,...patch});
    await h.ui.decision(ref,at);
    assert.match(h.page.markup,/일치하지 않습니다/);
    assert.doesNotMatch(h.page.markup,/판단 원본|이 판단에 질문/);
    await h.click('ask',ref);
  }
  await h.ui.decision('invalid');
  await h.ui.decision(ref,'invalid');
  assert.equal(h.calls.length,5);
  assert.equal(h.asks.length,0);
});

test('오너 변경과 자료 철회 시 원문을 지우고 재점검은 동일 기준 시각에 한정한다',async()=>{
  const h=harness();
  h.reply(decision);
  await h.ui.decision(ref);
  assert.match(h.page.markup,/판단 원본/);
  h.reply({...decision,delivery:'restricted'});
  h.advance();
  await h.ui.received(h.snapshot);
  assert.equal(new URL(h.calls[1]!,'https://example.test').searchParams.get('outcomeAsOf'),at);
  assert.doesNotMatch(h.page.markup,/판단 원본|이 판단에 질문/);
  assert.match(h.page.markup,/철회/);
  await h.ui.received({...h.snapshot,canManageStrategy:false});
  assert.equal(h.page.open,false);
  assert.equal(h.page.markup,'');
});

test('403·404·409·503 시 기존 내용을 지우며 일시 장애만 같은 주소로 직접 재조회한다',async()=>{
  for(const status of [403,404,409,503]){
    const h=harness();
    h.reply(decision);
    await h.ui.decision(ref,at);
    h.advance();
    h.reply(Promise.reject({status,message:'민감한 상세 정보'}));
    await h.ui.received(h.snapshot);
    assert.doesNotMatch(h.page.markup,/판단 원본|민감한 상세 정보|이 판단에 질문/);
    h.reply(decision);
    await h.click('retry');
    assert.equal(h.calls.length,status===503?3:2);
    assert.equal(h.calls[0],h.calls.at(-1));
    assert.equal(h.page.markup.includes('판단 원본'),status===503);
  }
});

test('판단에 연결된 판본을 재검사할 때 문서와 판단을 모두 고정하고 철회된 발췌문은 지운다',async()=>{
  const h=harness(), edition='edition:111';
  h.reply({...decision,documents:[{title:'제공 자료',edition,path:'news[0]'}]});
  await h.ui.decision(ref,at);
  h.reply({ref:edition,title:'자료',excerpt:'허용 발췌문',mentions:[]});
  await h.click('edition',edition);
  assert.match(h.page.markup,/허용 발췌문/);
  h.advance();
  h.reply(Promise.reject({status:404}));
  await h.ui.received(h.snapshot);
  assert.equal(h.calls[1],h.calls[2]);
  const params=new URL(h.calls[2]!,'https://example.test').searchParams;
  assert.equal(params.get('ref'),edition);
  assert.equal(params.get('decision'),ref);
  assert.doesNotMatch(h.page.markup,/허용 발췌문/);
  h.reply(decision);
  await h.click('back');
  assert.equal(h.calls[0],h.calls[3]);
});
