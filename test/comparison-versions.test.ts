import test from 'node:test';
import assert from 'node:assert/strict';
import {breakdowns} from '../src/comparison-performance.ts';

test('같은 전략 번호도 내용과 검증 분할이 다르면 별도 집계하고 모델과 프롬프트 변경을 분리한다',()=>{
  const samples=['a','b','c','d'].map((marker,n)=>({marker,model:n===1?'beta':'alpha',
    prompt:n===2?'p2':'p1',strategyVersion:1,strategy:n===1?'hash2':'hash1',
    split:n===3?'holdout' as const:'review' as const}));
  const rows=samples.map(({marker},i)=>({marker,kind:'sell' as const,symbol:'A',ref:'S1',benchmark:'SP500',day:'2026-11-02',
    levels:([1,5,20] as const).map(horizon=>({horizon,stockPct:-i,relativePct:i===1?null:-i-1,benchmarkPct:1,reason:null}))}));
  const result=breakdowns(rows,samples);
  assert.equal(result.length,9);
  const model=result.find(b=>b.axis==='model'&&b.key==='alpha'&&b.split==='review')!;
  assert.equal(model.sessions,2);
  assert.equal(model.groups.length,3);
  assert.equal(model.groups[0].relativePct,-2);
  const prompt=result.find(b=>b.axis==='prompt'&&b.key==='p1'&&b.split==='review')!;
  assert.equal(prompt.groups[0].stockCount,2);
  assert.equal(prompt.groups[0].paired,1);
  assert.equal(result.filter(b=>b.axis==='strategy'&&b.split==='review').length,2);
  assert.equal(result.filter(b=>b.split==='holdout').every(b=>b.groups[2].stockPct===-3),true);
});
