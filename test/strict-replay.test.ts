import {test} from 'node:test';
import assert from 'node:assert/strict';
import { replayAtDecision } from '../src/semantic/strict-replay.ts';

const cutoff='2024-03-06T23:10:00.000Z',at='2024-03-06T23:13:00.000Z';
const source={ref:'candidate:K',market:'KR',side:'buy',symbol:'005930',at,cutoff,barDay:'2024-03-06',
  close:51000,reason:'매출 증가',hiddenOutcome:'체결 내역'};
function stub(anchor:unknown){
  const calls:{sql:string;params:unknown[]}[]=[];
  const reader={query:async(sql:string,params:unknown[])=>{
    calls.push({sql,params});
    return {rows:calls.length===1&&anchor?[anchor]:[]};
  }} as unknown as Parameters<typeof replayAtDecision>[1];
  return {reader,calls};
}
test('과거 회차가 없거나 회차의 시간 순서가 어긋나면 현재 자료를 조회하지 않는다',async()=>{
  for(const item of [undefined,{...source,cutoff:null},{...source,at:'invalid'},{...source,at:cutoff,cutoff:at}]){
    const {reader,calls}=stub(item);
    assert.ok('error' in await replayAtDecision({kind:'candidate',id:'K'},reader));
    assert.equal(calls.length,1);
  }
});
test('장전 입력을 선별한 시각으로 모든 검색을 제한하고 주문은 연결 키로만 쓴다',async()=>{
  const {reader,calls}=stub(source);
  const view=await replayAtDecision({kind:'order',id:'O-9'},reader);
  assert.ok(view.knownThen);
  assert.equal(view.knownThen.reference?.close,51000);
  assert.equal(view.decision.cutoff,cutoff);
  assert.equal(view.decision.at,at);
  assert.doesNotMatch(JSON.stringify(view),/learnedLater|체결 내역/);
  assert.match(calls[0].sql,/SELECT candidate_id FROM orders/);
  for (const {params} of calls.slice(1))assert.ok(params.includes(cutoff));
});
