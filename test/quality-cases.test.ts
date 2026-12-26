import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkSet, fixtureReply, questionInput, questionList, scoreCase, type TrialAnswer } from '../src/quality-cases.ts';
const scripts=new Map<string,TrialAnswer>(JSON.parse(readFileSync(new URL('../eval/ax-scripts.json',import.meta.url),'utf8')));
test('isolated scenarios have separate prompts and grading material, stable dates, no network',t=>{
  t.mock.method(globalThis,'fetch',()=>{throw Error('network forbidden')});
  assert.equal(checkSet(),true);
  const all=questionList();
  assert.equal(all.length,30);
  for(const q of all){
    const input=questionInput(q.id);
    assert.deepEqual(Object.keys(input).sort(),['access','asOf','cutoff','id','question','records']);
    const now=input.asOf;
    input.asOf='mutated';
    assert.equal(questionInput(q.id).asOf,now);
    assert(!/expected|forbidden|expectTools|"claims"/.test(JSON.stringify(input.records)));
    assert(fixtureReply(input,scripts));
  }
});
test('wrong values, invented citations, omitted facts, double answers and extra fields fail',()=>{
  const q=questionInput('Q01'),refs=q.records.map(r=>r.ref),reply=fixtureReply(q,scripts);
  assert(scoreCase(q.id,reply,refs).pass);
  assert(!scoreCase(q.id,reply,[]).pass);
  for(const f of [
    (r:TrialAnswer)=>r.claims[0].value='거짓',
    (r:TrialAnswer)=>r.claims[0].refs=['invented'],
    (r:TrialAnswer)=>r.claims.pop(),
    (r:TrialAnswer)=>r.claims.push(r.claims[0]),
    (r:TrialAnswer)=>Object.assign(r,{action:'submit'}),
  ]){
    const attempt=structuredClone(reply);f(attempt);
    assert(!scoreCase(q.id,attempt,refs).pass);
  }
  assert(!scoreCase('Q27',fixtureReply(questionInput('Q27'),scripts),questionInput('Q27').records.map(e=>e.ref)).pass);
});
