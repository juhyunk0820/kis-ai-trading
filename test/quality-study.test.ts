import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewStudy} from '../src/quality-study.ts';

// Synthetic, fixed export. Three pairs have deltas +80, +100, -30 ms.
function example(mixed=false,hideLast=false){
  const rows:[string,string,string[]][][]=[
    [['매수 신호','20일 고점 돌파',['signal:1','intent:1']],['후보의 출처','채택 전략',['candidate:INT-1']],
      ['체결 결과','3주 전량 체결',['order:O-9','journal:1']]],
    [['제한 사유','종목 비중 한도 초과',['proposal:D-1']],['제안 상태','오너 확인 대기',['proposal:D-1']],
      ['주문 결과','미제출',['candidate:D-1']]],
    [['당시 확인 가능했던 공시','주요사항보고서',['disclosure:2026120400001']],['당시 사용 가능했던 뉴스','N-1만',['news:N-1']]],
  ];
  const attempts=[100,40,40,20,140,70].map((humanMs,i)=>{
    const q=i%3,ax=i%2===1;
    const result=rows[q].map(([name,expectedAnswer,requiredRefs],k)=>{
      const correct=!(mixed&&i===0&&k===2);
      return {name,expectedAnswer,answer:correct?expectedAnswer:'미체결',correct,sourceRefs:requiredRefs.slice(),requiredRefs,
        viewed:true,supported:correct};
    });
    const failed=mixed&&i===1;
    return {id:'Q'+(q+1),method:ax?'ax':'manual',humanMs,hidden:hideLast&&q===2,corrections:1,
      openedRefs:[...new Set(result.flatMap(r=>r.requiredRefs))],result,passed:!failed&&result.every(f=>f.correct),
      model:ax?{model:'example',calls:2,elapsedMs:1000,failed,promptVersion:null,sourceIds:['T-1'],
        inputTokens:null,outputTokens:null,cachedTokens:null,costUsd:null}:null};
  });
  const summary=['manual','ax'].map((method,i)=>({method,completed:3,passed:mixed?2:3,humanMs:i?130:280,
    corrections:3,facts:8,correct:!i&&mixed?7:8,missing:!i&&mixed?1:0,missingPct:!i&&mixed?12.5:0,modelMs:i?3000:0}));
  const pairs=[80,100,-30].map((differenceMs,i)=>({id:'Q'+(i+1),manualMs:[100,140,40][i],axMs:[20,40,70][i],
    modelMs:1000,hidden:hideLast&&i===2,eligible:i===2?!hideLast:!mixed,differenceMs}));
  return {version:1,study:'KIS AX paired review',startedAt:'2026-12-22T02:20:35.000Z',attempts,summary,pairs,
    meanHumanDifferenceMs:mixed?(hideLast?null:-30):hideLast?90:50};
}

test('study checks the recorded human and model clocks separately and drops raw answers',()=>{
  const data=example(),r=reviewStudy(data);
  assert.equal(r.meanHumanDifferenceMs,50);
  assert.equal(r.eligiblePairs,3);
  assert.equal(r.summary[1].modelMs,3000);
  assert.equal(r.summary[1].humanMs,130);
  assert(!JSON.stringify(r).includes('고점 돌파'));
  assert.equal(reviewStudy(Object.fromEntries(Object.entries(data).reverse())).fingerprint,r.fingerprint);
  data.startedAt='2026-12-22T02:21:35.000Z';
  assert.notEqual(reviewStudy(data).fingerprint,r.fingerprint);
});
test('wrong answer and model failure affect passing, not denominators, and hidden pairs do not affect the mean',()=>{
  const mixed=reviewStudy(example(true));
  assert.equal(mixed.summary[0].missingPct,12.5);
  assert.equal(mixed.summary[1].modelFailures,1);
  assert.equal(mixed.summary[1].passed,2);
  assert.equal(mixed.summary[1].facts,8);
  assert.equal(mixed.eligiblePairs,1);
  assert.equal(mixed.meanHumanDifferenceMs,-30);
  const none=reviewStudy(example(true,true));
  assert.equal(none.eligiblePairs,0);
  assert.equal(none.summary[1].hidden,1);
  assert.equal(none.meanHumanDifferenceMs,null);
});
test('reject forged choices, sources, metrics, malformed trials and duplicate pairs',()=>{
  for(const mutate of [
    d=>d.attempts[0].result[0].answer='거래량 감소',
    d=>d.attempts[0].openedRefs.pop(),
    d=>d.attempts[1].result[1].sourceRefs=[],
    d=>d.attempts[3].model!.failed=true,
    d=>d.attempts[3].model!.calls=7,
    d=>d.attempts[1].result[0].expectedAnswer='임의',
    d=>d.attempts[0].humanMs=-1,
    d=>d.attempts[1].method='manual',
    d=>d.attempts[3].id='Q3',
    d=>d.attempts[2].passed=false,
    d=>Object.assign(d.attempts[5],{personal:'reject'}),
    d=>d.summary[1].humanMs++,
    d=>d.pairs[0].differenceMs++,
    d=>d.meanHumanDifferenceMs=1,
  ] as ((d:ReturnType<typeof example>)=>unknown)[]){
    const data=example();mutate(data);
    assert.throws(()=>reviewStudy(data));
  }
  assert.throws(()=>reviewStudy({version:1,rows:[]}));
});
