import test from 'node:test';
import assert from 'node:assert/strict';
import {inDatabase,skip} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {autoCohorts,cohortApi} from '../src/comparison-cohorts.ts';
import {bindScope} from '../src/ontology.ts';

test('가격 정정은 다음 판에만 적용하며 과거판도 철회된 원본으로 열 수 없다',{skip},()=>inDatabase(async db=>{
  const day='2026-12-08',market='US',now=new Date(day+'T22:00Z'),later=new Date('2026-12-09T22:00Z');
  await seedShadow(db,market,day);
  await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
    VALUES ('US','stock','NVDA',$1,1,'2026-12-08T21:00Z','2026-12-08T21:01Z',100,110,'kis.daily','adjusted'),
      ('US','stock','NVDA',$1,2,'2026-12-08T21:00Z','2026-12-09T21:01Z',100,120,'kis.daily','adjusted')`,[day]);
  const first=await cohortApi(db,'POST',null,{market,from:day,to:day},now);
  assert('cohort' in first.body);
  const {cohort,performance}=first.body;
  assert.equal(first.body.revisions.length,1);
  const get=(v:string|null=null)=>cohortApi(db,'GET',cohort.id,null,later,v);
  await autoCohorts(db,await bindScope(db),later);
  const next=await get();
  assert('cohort' in next.body);
  assert.equal(next.body.revisions.length,2);
  assert.equal(next.body.cohort.digest,cohort.digest);
  assert.notEqual(next.body.performance.digest,performance.digest);
  assert.equal(Math.round(next.body.performance.rows[0].levels[0].stockPct!),20);
  const prior=await get(performance.digest);
  assert('cohort' in prior.body);
  assert.deepEqual(prior.body.performance,performance);
  assert.equal((await get('x')).status,422);
  assert.equal((await get('0'.repeat(64))).status,409);
  await assert.rejects(db.query("UPDATE comparison_results SET seal='x'"),/immutable/);
  await db.query("UPDATE research SET model_allowed=false");
  assert.equal((await get(performance.digest)).status,409);
}));
