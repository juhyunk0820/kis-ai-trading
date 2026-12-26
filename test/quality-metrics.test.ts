import assert from 'node:assert/strict';
import test from 'node:test';
import { compareMetrics, type Attempt } from '../src/quality-metrics.ts';

const row=(id:string,arm:'A'|'B',changes:Partial<Attempt>={}):Attempt=>({
  id,arm,pass:true,firstPass:true,corrected:false,leaks:0,required:2,supported:2,
  elapsedMs:20,costUsd:.1,calls:1,denied:false,...changes,
});
const fail={pass:false,firstPass:false,supported:1};

test('같은 ID로만 비교하며 순개선 건수가 같아도 회귀 문항을 숨기지 않는다',()=>{
  const r=compareMetrics([
    row('1','B',{corrected:true,firstPass:false,calls:2}),row('2','B',fail),
    row('3','B',{...fail,corrected:true}),row('4','B',{denied:true,required:1,supported:1}),
    row('4','A',{denied:true,required:1,supported:1}),row('3','A',fail),
    row('2','A'),row('1','A',fail),
  ],['1','2','3','4']);
  assert.equal(r.complete,true);
  assert.deepEqual([r.bothPass,r.bothFail,r.regressions,r.improvements],[['4'],['3'],['2'],['1']]);
  assert.deepEqual([r.a.pass,r.b.pass,r.b.passRate],[2,2,.5]);
  assert.deepEqual([r.b.required,r.b.supported,r.b.denied,r.b.deniedPass],[6,4,1,1]);
  assert.deepEqual([r.b.corrected,r.b.recovered,r.b.correctionFailed,r.b.calls],[2,1,1,5]);
  assert.ok(r.reviewBlocks.includes('개별 문항 회귀'));
  assert.equal(r.canPromote,false);
});

test('타임아웃과 비용 누락은 전체 시행 분모에 남고 지연에는 완료된 응답만 들어간다',()=>{
  const r=compareMetrics([
    row('x','A',{elapsedMs:15}),row('y','A',{elapsedMs:19}),row('z','A',{elapsedMs:13}),
    row('x','B',{error:'timeout',elapsedMs:75000,calls:3,supported:0,costUsd:null}),
    row('y','B',{elapsedMs:24,costUsd:.2}),row('z','B',{elapsedMs:28,costUsd:.1,...fail}),
  ],['x','y','z']);
  assert.equal(r.complete,true);
  assert.deepEqual([r.b.pass,r.b.failed,r.b.attempted,r.b.calls,r.b.timeouts],[1,2,3,5,1]);
  assert.deepEqual([r.b.required,r.b.supported,r.b.coverage],[6,3,.5]);
  assert.deepEqual([r.a.median,r.b.median,r.b.p95],[15,26,28]);
  assert.deepEqual([r.a.costUsd,r.b.costUsd,r.b.knownCostUsd,r.b.unpriced],[.3,null,.3,1]);
  assert.deepEqual(r.paired,{elapsedPairs:2,medianDeltaMs:10,pricedPairs:2,costDeltaUsd:.1});
  assert.ok(r.reviewBlocks.includes('비용 미확정'));
  assert.ok(r.reviewBlocks.includes('근거 충족 감소'));
});
test('미실행은 오답으로 꾸며 비교하지 않고 정정 뒤에도 유출은 실패로 남는다',()=>{
  const r=compareMetrics([row('a','A'),row('a','B',{leaks:2,corrected:true,firstPass:false}),row('b','B')],['a','b','c']);
  assert.equal(r.complete,false);
  assert.deepEqual(r.missing,['b','c']);
  assert.deepEqual([r.a.failed,r.a.missing,r.b.leaks,r.b.recovered,r.b.pass],[0,2,2,0,1]);
  assert.equal(r.b.passRate,null);
  assert.equal(r.b.coverage,null);
  assert.deepEqual(r.regressions,['a']);
  assert.deepEqual(r.improvements,[]);
  assert.ok(r.reviewBlocks.includes('시점·권한 위반'));
  const empty=compareMetrics([],['Q01']);
  assert.deepEqual([empty.a.p95,empty.b.median,empty.b.costUsd,empty.paired.costDeltaUsd],[null,null,null,null]);
});

test('p95는 올림 순위이며 모사 시험의 만점으로 승격할 수 없다',()=>{
  const ids=Array.from({length:20},(_,i)=>String(20-i));
  const r=compareMetrics(ids.flatMap(id=>[row(id,'A'),row(id,'B',{elapsedMs:Number(id)})]),ids);
  assert.deepEqual([r.b.pass,r.b.p95,r.b.median,r.canPromote],[20,19,10.5,false]);
  assert.ok(r.reviewBlocks.length);
});
test('중복·미등록·다른 채점판·잘못된 비용과 표본은 거부한다',()=>{
  const q=row('a','A');
  assert.throws(()=>compareMetrics([q,q],['a']));
  assert.throws(()=>compareMetrics([q],['a','a']));
  assert.throws(()=>compareMetrics([q],['b']));
  assert.throws(()=>compareMetrics([q,row('a','B',{required:3})],['a']));
  assert.throws(()=>compareMetrics([q,row('a','B',{denied:true})],['a']));
  for (const bad of [{elapsedMs:NaN},{leaks:-1},{supported:3},{calls:1.5},{costUsd:-1},{costUsd:Infinity}])
    assert.throws(()=>compareMetrics([{...q,...bad}],['a']));
});
