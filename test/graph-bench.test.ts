import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {graphPlan, replayPair, baselineReceipt} from '../src/graph-bench.ts';
import {toolEvidence} from '../src/ax-supervisor.ts';
import {fingerprint,questionInput} from '../src/quality-cases.ts';

const specs=JSON.parse(readFileSync(new URL('../docs/design-notes/v0.7.0/cases.json',import.meta.url),'utf8'));

test('v0.6 고정 비교 표본과 시계 · 답변키 격리, 순서 교차, 양쪽 독립 복제',()=>{
  const plan=graphPlan(specs);
  assert.equal(plan.inputs.length,36);
  assert.equal(plan.fixtures.length,24);
  assert(!plan.fixtures.some(x=>'expect' in x||'required' in x||'forbidden' in x));
  assert.throws(()=>graphPlan([...specs].reverse()));
  for(const [i,input] of plan.inputs.entries()){
    const [a,b]=replayPair(input,i);
    assert.equal(a.sourceHash,b.sourceHash);
    assert.equal(a.pairId,b.pairId);
    assert.equal(+a.now(),Date.parse(input.asOf));
    assert.equal(+a.cutoff(),Date.parse('cutoff' in input?input.cutoff:input.asOf));
    assert.notEqual(a.arm,b.arm);
    assert.notEqual(a.arm,replayPair(input,i,1)[0].arm);
    assert.notEqual(a.pairId,replayPair(input,i,1)[0].pairId);
    a.input.question='변조';
    assert.equal(fingerprint(b.input),b.sourceHash);
    assert.equal(fingerprint(input),b.sourceHash);
    const receipt=baselineReceipt(input,toolEvidence);
    if(receipt.denied){
      assert.deepEqual(receipt.delivered,[]);
      assert.equal(receipt.frameHash,null);
    }else{
      assert.deepEqual(receipt.selected,receipt.delivered);
      assert(receipt.frameHash);
    }
  }
});

test('거부·잘림·잘못된 시각은 전달 증빙을 만들지 않음',()=>{
  for(const id of ['Q12','Q22']){
    assert(baselineReceipt(questionInput(id),()=>assert.fail('거부 자료 접근')).denied);
  }
  const input=questionInput('Q01');
  input.records[0].text='가'.repeat(13000);
  const result=baselineReceipt(input,toolEvidence);
  assert(result.truncated);
  assert.deepEqual(result.delivered,[]);
  assert.throws(()=>replayPair({...input,cutoff:'잘못된 시각'},0));
  assert.throws(()=>replayPair({...input,cutoff:'2099-01-01T00:00:00Z'},0));
});
