import {test} from 'node:test';
import assert from 'node:assert/strict';
import {skip,inDatabase} from './support/ontology.ts';
import {shadowOutcomes} from '../src/shadow-evaluation.ts';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';

const day='2026-11-02',instrument={symbol:'NVDA',exchange:'NASD'};
const closeTo=(n:number|null,v:number)=>assert(n!==null&&Math.abs(n-v)<1e-8);
test('장중·휴장·거래소 충돌 시 평가를 보류하고 주문과 가격을 조회하지 않는다',async()=>{
  const c={query:async()=>{throw Error('unexpected query');}};
  const t=new Date('2026-12-05T00:00Z');
  for(const a of [
    await shadowOutcomes(c,'US',day,[instrument],new Date('2026-11-02T20:59Z')),
    await shadowOutcomes(c,'US','2026-11-26',[instrument],t),
    await shadowOutcomes(c,'US','2026-02-30',[instrument],t),
    await shadowOutcomes(c,'KR',day,[{symbol:'000000',exchange:'KRX'}],t),
    await shadowOutcomes(c,'US',day,[instrument,{...instrument,exchange:'NYS'}],t),
  ])assert(a[0].levels.every(s=>s.reason&&s.relativePct===null));
  assert.deepEqual(await shadowOutcomes(c,'US',day,[],t),[]);
});

test('선정 여부와 관계없이 같은 회차의 1·5·20 거래일 수익률과 지수 대비 차이를 집계한다',{skip},()=>inDatabase(async db=>{
  const fixture=syntheticEvaluation();
  for(const p of fixture.prices){
    await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[p.market,p.kind,p.symbol,p.day,p.revision,p.sessionClose,p.observedAt,p.open,p.close,p.source,p.adjustment]);
  }
  await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
    VALUES ('US','stock','NVDA','2026-11-02',2,'2026-11-02T21:00Z','2026-12-06T16:10Z',100,200,'corrected','adjusted'),
    ('KR','stock','000001','2026-11-02',1,'2026-11-02T06:30Z','2026-11-02T06:32Z',100,102,'sample','adjusted'),
    ('KR','stock','000002','2026-11-02',1,'2026-11-02T06:30Z','2026-11-02T06:32Z',100,103,'sample','adjusted'),
    ('KR','index','KOSDAQ','2026-11-02',1,'2026-11-02T06:30Z','2026-11-02T06:32Z',3000,3060,'sample','index'),
    ('KR','stock','000003','2026-11-02',1,'2026-11-02T06:20Z','2026-11-02T06:32Z',100,104,'wrong-close','adjusted')`);
  const t=new Date(fixture.asOf);
  const us=await shadowOutcomes(db,'US',day,[instrument,{symbol:'AMD',exchange:'NASD'},{symbol:'MISSING',exchange:'NYS'}],t);
  assert.deepEqual(us.map(x=>x.symbol),['NVDA','AMD','MISSING']);
  assert.deepEqual(us[0].levels.map(x=>x.horizon),[1,5,20]);
  for(const [i,n] of [1,6,12].entries()){
    const x=us[0].levels[i];
    assert.equal(x.reason,null);
    closeTo(x.stockPct,n);closeTo(x.benchmarkPct,[0.5,2,5][i]);closeTo(x.relativePct,[0.5,4,7][i]);
  }
  closeTo(us[1].levels[0].relativePct,1.5);
  assert(us[2].levels.every(s=>s.reason&&s.relativePct===null));
  const early=await shadowOutcomes(db,'US',day,[instrument],new Date('2026-11-06T20:55Z'));
  assert(early[0].levels.slice(1).every(s=>s.reason&&s.stockPct===null));
  const corrected=await shadowOutcomes(db,'US',day,[instrument],new Date('2026-12-07T12:00Z'));
  closeTo(corrected[0].levels[0].stockPct,100);
  const kr=await shadowOutcomes(db,'KR',day,[{symbol:'000001',exchange:'KOSPI'},{symbol:'000002',exchange:'KOSDAQ'},{symbol:'000003',exchange:'KOSDAQ'}],t);
  closeTo(kr[0].levels[0].benchmarkPct,1);
  closeTo(kr[1].levels[0].benchmarkPct,2);
  assert.equal(kr[2].levels[0].relativePct,null);
  assert(kr[2].levels[0].reason);
}));
