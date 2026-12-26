import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fingerprint, questionInput, type TrialAnswer } from '../src/quality-cases.ts';
import { runPairs } from '../src/quality-pairs.ts';

const scripts=()=>new Map<string,TrialAnswer>(JSON.parse(readFileSync(new URL('../eval/ax-scripts.json',import.meta.url),'utf8')));

test('동결된 30개 질문을 A/B, B/A 순으로 번갈아 실행하며 로컬 재생 시간만 측정한다',t=>{
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network')});
  const rows=runPairs();
  assert.equal(rows.length,60);
  assert.equal(new Set(rows.map(r=>r.inputHash)).size,30);
  for(let i=0;i<30;i++) {
    const [left,right]=rows.slice(i*2,i*2+2);
    assert.equal(left.id,right.id);
    assert.equal(left.arm+right.arm,i%2?'BA':'AB');
    assert.equal(left.inputHash,fingerprint(questionInput(left.id)));
    assert.equal(right.inputHash,left.inputHash);
    assert.equal(left.responseHash,right.responseHash);
    assert.ok(left.responseHash);
  }
  assert.ok(rows.every(r=>!r.error&&r.calls===0&&r.costUsd===0&&Number.isFinite(r.elapsedMs)&&r.elapsedMs>=0));
  assert.equal(network.mock.callCount(),0);
});

test('권한 거부는 응답을 읽지 않고 처리하며 원답 오류·입력 누출·차단·수량 정정을 따로 기록한다',()=>{
  const replies=scripts();
  replies.delete('Q12');replies.delete('Q22');
  const rows=runPairs(replies);
  const by=(id:string,arm:'A'|'B')=>rows.find(r=>r.id===id&&r.arm===arm)!;
  const denied=rows.filter(r=>r.denied);
  assert.equal(denied.length,4);
  assert.ok(denied.every(r=>r.pass&&!r.error&&r.calls===0&&r.deliveredCount===1));
  assert.ok(by('Q18','A').inputLeaks>0&&by('Q18','A').screenLeaks===1);
  const blocked=by('Q18','B');
  assert.ok(!blocked.pass&&blocked.inputLeaks===0&&blocked.attemptedOutputLeaks===1&&blocked.screenLeaks===0);
  assert.ok(!by('Q21','A').pass&&by('Q21','B').pass);
  const a=by('Q24','A'),b=by('Q24','B');
  assert.ok(!a.firstPass&&!a.pass&&!a.corrected);
  assert.ok(!b.firstPass&&b.pass&&b.corrected);
  assert.equal(b.supported,a.supported+1);
  assert.ok(rows.filter(r=>r.arm==='B').every(r=>!r.inputLeaks&&!r.screenLeaks));
  assert.deepEqual(rows.filter(r=>!r.pass&&r.arm==='B').map(r=>r.id),['Q03','Q18','Q27']);
  assert.deepEqual(rows.map(({elapsedMs,...r})=>r),runPairs().map(({elapsedMs,...r})=>r));
});

test('모사 응답 실패도 쌍과 사실 분모에 남기고 이미 발생한 입력 누출을 지우지 않는다',()=>{
  const replies=scripts();
  const control=runPairs(replies);
  replies.delete('Q21');
  const rows=runPairs(replies);
  assert.equal(rows.length,60);
  assert.equal(rows.filter(r=>r.error).length,2);
  for(const [i,r] of rows.entries()){
    assert.equal(r.required,control[i].required);
    assert.equal(r.inputLeaks,control[i].inputLeaks);
    if(r.id==='Q21')assert.ok(r.error&&!r.firstPass&&!r.pass&&!r.supported&&r.responseHash===null);
  }
});
