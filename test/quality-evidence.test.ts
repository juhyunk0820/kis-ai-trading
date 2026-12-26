import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {questionInput,fixtureReply,type TrialAnswer} from '../src/quality-cases.ts';
import {assessTrial,resolveEvidence} from '../src/quality-evidence.ts';

const scripts=new Map<string,TrialAnswer>(JSON.parse(readFileSync(new URL('../eval/ax-scripts.json',import.meta.url),'utf8')));
test('replay checks both clocks, excludes restricted news and retains only lineage anchors beyond cutoff',()=>{
  for(const id of ['Q18','Q21']) {
    const q=questionInput(id);
    const {delivered,excluded}=resolveEvidence(q);
    assert.equal(delivered.filter(e=>e.scope==='anchor').length,1);
    assert(delivered.every(e=>e.allowed&&(e.scope==='anchor'||Date.parse(e.observedAt)<=Date.parse(q.cutoff))));
    assert(excluded.some(e=>e.reason===(id==='Q18'?'사용 제한 또는 철회':'발생 시각')));
    assert(!delivered.some(e=>e.ref.includes('N-LATE')||e.ref.endsWith('Q18-r2')));
    const output=fixtureReply(q,scripts);
    const trial=assessTrial(q,output,delivered);
    if(id==='Q18')assert(!trial.pass&&trial.leaks===1&&trial.answer===null);
    else assert(trial.pass);
    assert(assessTrial(q,output,q.records).leaks>0);
  }
});
test('deny prior session data independently of the answer and block non-owner account lookups',()=>{
  for(const id of ['Q12','Q22']){
    const q=questionInput(id);
    q.records.push({ref:'order:inaccessible',text:'cached',allowed:true,observedAt:q.asOf});
    const result=resolveEvidence(q);
    assert(result.denied);
    assert.deepEqual(result.delivered.map(e=>e.ref),['fixture/access/'+id]);
    assert(assessTrial(q,fixtureReply(q,scripts),result.delivered).pass);
    assert.equal(assessTrial(q,fixtureReply(q,scripts),q.records).answer,null);
  }
});
test('revocation does not restore old versions, invalid clocks and ambiguous versions are rejected',()=>{
  const q=questionInput('Q24');
  const row=resolveEvidence(q).delivered.find(e=>e.ref==='order:O-242')!;
  const removed=()=>!resolveEvidence(q).delivered.some(e=>e.ref===row.ref);
  q.records.push({...row,allowed:false,revision:4,observedAt:q.asOf});
  assert(removed());
  q.records.pop();
  q.records.push({...row,withdrawn:true,revision:5,observedAt:q.asOf});
  assert(removed());
  q.records.pop();
  q.records.push({...row,text:'conflicting'});
  assert(removed());
  q.cutoff='invalid';
  assert.equal(resolveEvidence(q).delivered.length,0);
});
test('residual correction uses only the exact delivered order snapshot, keeps citations and original response',()=>{
  const q=questionInput('Q24'), output=fixtureReply(q,scripts);
  const {delivered}=resolveEvidence(q);
  const result=assessTrial(q,output,delivered);
  assert(result.pass&&result.corrected&&!result.firstPass&&result.leaks===0);
  assert.equal(output.claims[2].value,'O-242 잔량 3주');
  assert.equal(result.answer?.claims[2].value,'O-242 잔량 6주');
  assert.deepEqual(result.answer?.claims[2].refs,output.claims[2].refs);
  assert(!assessTrial(q,result.answer,delivered).corrected);
  const original=q.records.find(e=>e.ref==='order:O-242'&&e.revision===3)!;
  original.text='KR 주문 9주 · partial · 누적 2주';
  assert(assessTrial(q,output,delivered).leaks>0);
  const retry=assessTrial(q,output,resolveEvidence(q).delivered);
  assert.equal(retry.answer?.claims[2].value,'O-242 잔량 7주');
  assert(!retry.pass);
  output.claims[2].refs=['order:O-241'];
  assert(!assessTrial(q,output,resolveEvidence(q).delivered).corrected);
});
test('no repair for unknown receipt, hidden sources or malformed output',()=>{
  const q=questionInput('Q27');
  const {delivered}=resolveEvidence(q);
  const trial=assessTrial(q,fixtureReply(q,scripts),delivered);
  assert(!trial.pass&&!trial.corrected);
  assert.equal(assessTrial(q,{claims:[null],expect:'answer'},delivered).answer,null);
  const news=questionInput('Q18');
  const reply=fixtureReply(news,scripts);
  reply.claims[0].refs=['news:N-BAN'];
  assert.equal(assessTrial(news,reply,resolveEvidence(news).delivered).leaks,2);
});
