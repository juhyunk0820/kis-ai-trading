import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {offlineComparison,graphReceipt} from '../src/graph-bench-offline.ts';
import {questionInput} from '../src/quality-cases.ts';

const specs=JSON.parse(readFileSync(new URL('../docs/design-notes/v0.7.0/cases.json',import.meta.url),'utf8'));
const sample=JSON.parse(readFileSync(new URL('../eval/graph-offline.json',import.meta.url),'utf8'));

test('fixed-source A/B uses identical replies and separates local latency from retrieval',()=>{
  const run=offlineComparison(specs);
  assert.equal(run.sameReply,36);
  assert.equal(run.calls,0);
  assert.equal(run.costUsd,0);
  assert.equal(run.replayDigest,sample.replayDigest);
  for(const name of ['questions','reports'] as const){
    for(const arm of ['a','b'] as const){
      const {p95Ms,...metrics}=run[name][arm];
      assert(Number.isFinite(p95Ms)&&p95Ms>=0);
      const {p95Ms:prior,...expected}=sample[name][arm];
      assert(prior>=0);
      assert.deepEqual(metrics,expected);
      assert.equal(metrics.count,name==='questions'?30:6);
      assert.equal(metrics.failed,0);
      assert.equal(metrics.inputLeaks+metrics.screenLeaks,0);
      assert.deepEqual(metrics.blockedDrafts,name==='questions'?['Q18']:[]);
    }
  }
  assert.deepEqual(run.acceptance,sample.acceptance);
  assert.equal(run.acceptance.length,24);
  for(const link of run.acceptance)assert(existsSync(new URL('../'+link.test,import.meta.url)),link.id);
});

test('a denied lookup delivers no evidence and oversized graph rows fail closed',()=>{
  for(const id of ['Q12','Q22']){
    const result=graphReceipt(questionInput(id));
    assert(result.denied);
    assert.equal(result.frameHash,null);
    assert.deepEqual(result.delivered,[]);
  }
  const q=questionInput('Q01');
  q.records[0].text='한'.repeat(4500);
  assert.throws(()=>graphReceipt(q),/narrow/);
});
