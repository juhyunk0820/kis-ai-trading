import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {articleLink,checkedDetail,graphRequest,kstInput} from '../src/graph-text.ts';
test('근거 원문은 허용한 SBH News HTTPS 주소만 연다',()=>{
  for(const good of ['https://www.sbhnews.com/a','https://sbhnews.com/article?item=2'])assert.equal(articleLink(good),good);
  for(const bad of ['http://sbhnews.com/a','https://sbhnews.com@fake.invalid/a','https://sbhnews.com.fake.invalid/a','javascript:alert(1)','https://sbhnews.com/\n'])
    assert.equal(articleLink(bad),null);
});
const cap={read:true,preview:true,paid:false,embedding:false};
const input={kind:'graph',symbol:'',market:'US',day:'',asOf:'',question:'왜 보류했어?',useModel:false,semantic:false};
const id='graph_isolated_001';
test('운용 화면의 단일 참조를 유지하고 AX 미리보기에는 결제 옵션을 기본 사용하지 않는다',()=>{
  const draft={market:'KR',symbol:'005930',day:'2026-12-03',decision:'order:O-017'};
  const p=graphRequest({...input,kind:'trade_review'}, {...cap,paid:true,embedding:true}, id, undefined,draft);
  assert.equal(p.path,'/api/ai/quality/preview');
  assert.equal(p.body.day,draft.day);
  assert.equal(p.body.market,'KR');
  assert.equal(p.body.decision,draft.decision);
  assert.equal(p.body.symbol,undefined);
  assert.equal(p.body.useModel,false);
  assert.equal(p.body.semantic,false);
  assert.equal(graphRequest(input,cap,id,undefined,{...draft,decision:undefined}).body.symbol,draft.symbol);
  assert.throws(()=>graphRequest(input,cap,id,draft,draft));
});
test('근거 추적은 전용 경로만 사용하고 유료 옵션은 권한과 선택을 모두 확인한다',()=>{
  const q=graphRequest(input,cap,id);
  assert.equal(q.path,'/api/ai/quality/graph');
  assert.deepEqual(q.body,{market:'US',requestId:id,question:input.question,useModel:false,semantic:false});
  const paid={...cap,paid:true,embedding:true},ask={...input,useModel:true,semantic:true};
  assert.deepEqual(graphRequest(ask,cap,id),q);
  assert.deepEqual(graphRequest(input,paid,id),q);
  assert(graphRequest(ask,paid,id).body.semantic);
  assert.equal(graphRequest({...ask,symbol:'NVDA'},paid,id).body.semantic,false);
  assert.throws(()=>graphRequest(input,{...cap,read:false},id));
  for(const kind of ['trade_review','market_brief','portfolio']){
    const p=graphRequest({...input,question:'',kind},cap,id);
    assert.equal(p.path,'/api/ai/quality/preview');
    assert.equal(p.body.kind,kind);
    assert.throws(()=>graphRequest({...input,kind},{...cap,preview:false},id));
  }
});
test('판단의 거래일·결과 기준을 고정하고 잘못된 한국 시각을 차단한다',()=>{
  const anchor={decision:'decision:plan-US-2026-12-28:S1',market:'US',day:'2026-12-28',asOf:'2026-12-28T14:45:07.121Z'};
  const job=graphRequest({...input,market:'KR',symbol:'005930',asOf:'2026-12-29 12:30'},cap,id,anchor);
  assert.equal(job.body.asOf,anchor.asOf);
  assert.equal(job.body.market,'US');
  assert.equal(job.body.symbol,undefined);
  assert.equal(job.body.decision,anchor.decision);
  assert.equal(kstInput('2026-12-29 00:05'),'2026-12-28T15:05:00.000Z');
  for(const invalid of ['2026-02-30 04:21','2026-12-29 24:00','23:35','2026-13-22 04:00'])
    assert.throws(()=>graphRequest({...input,asOf:invalid},cap,id));
});
test('근거 열람은 같은 주장과 원천을 재검사하고 바뀐 자료·권한을 차단한다',()=>{
  const r={status:'ready',proof:'original',market:'US',day:'2026-12-28',asOf:'2026-12-28T14:35:00Z',preview:false,
    facts:[{id:'F1',value:2},{id:'F2',value:5}],claims:[{factIds:['F1']}]};
  assert.equal(checkedDetail(r,r,'F1').value,2);
  assert.equal(checkedDetail(r,r,'F2'),null);
  for(const patch of [{proof:'changed'},{status:'denied'},{status:'unavailable'},{market:'KR'},{preview:true},{claims:[]},{asOf:'changed'}])
    assert.equal(checkedDetail(r,{...r,...patch},'F1'),null);
  const ui=readFileSync(new URL('../src/GraphRead.tsx',import.meta.url),'utf8');
  assert.match(ui,/recheck:true/);
  assert.match(ui,/mine!==generation.current/);
  assert.doesNotMatch(ui,/\/api\/(ax|report|orders)/);
});
