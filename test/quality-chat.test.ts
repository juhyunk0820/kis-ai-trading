import test from 'node:test';
import assert from 'node:assert/strict';
import {toolEvidence} from '../src/ax-supervisor.ts';
import {atDecision} from '../src/quality-chat.ts';
test('replay questions use isolated tools without current account or subsequent history',()=>{
  for(const q of ['어제 장전 AI 판단을 그때 자료로 다시 봐 줘','가장 최근 매수 주문을 판단할 때 이미 알려진 공시가 있었어?','당시 기준 후보 설명'])assert(atDecision(q));
  assert(!atDecision('삼성전자 1주 매수해봐'));
  assert(!atDecision('미국 매도 후 체결가보다 내린 사례를 찾아줘'));
});
test('failed and clipped responses do not retain citable ids; lists only deliver whole records',()=>{
  for(const raw of [{error:'x'},{found:false},{truncated:true},{x:'z'.repeat(12000)}]){
    const r=toolEvidence('T-7',raw);
    assert.equal(r.data,null);
    assert(!r.text.includes('T-7'));
  }
  const result=toolEvidence('T-1',[{ref:'first'}, {ref:'second',text:'x'.repeat(13000)}]);
  assert.deepEqual(result.data,[{ref:'first'}]);
  assert(JSON.parse(result.text).more);
});
