import test from 'node:test';
import assert from 'node:assert/strict';
import {inDatabase,skip} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {freezeSource} from '../src/comparison-source.ts';

test('한미 판단 당시의 종가와 전달 근거를 고정하고 이후 가격, 철회, 원본 교체를 구분한다',{skip},()=>inDatabase(async db=>{
  const {marker}=await seedShadow(db,'US','2026-12-08');
  const kr=await seedShadow(db,'KR','2026-12-09');
  const first=await freezeSource(db,marker);
  assert(first.ok,JSON.stringify(first));
  assert.equal(first.source.prices[0].close,100);
  assert.doesNotMatch(JSON.stringify(first.source),/합성 수주|cashKrw|traceId|broker_id/);
  await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
    SELECT market,kind,symbol,day,2,session_close,now(),120,source,adjustment FROM price_revisions WHERE market='US'`);
  const again=await freezeSource(db,marker);
  assert(again.ok&&again.digest===first.digest);
  assert.equal((await freezeSource(db,kr.marker)).ok,true);
  assert.equal((await db.query('SELECT * FROM comparison_sources')).rowCount,2);
  await assert.rejects(db.query("UPDATE comparison_sources SET digest='changed'"),/immutable/);
  await db.query("UPDATE ai_payloads SET request=NULL,response=NULL,archived_key='offline'");
  const archived=await freezeSource(db,marker);
  assert(archived.ok&&archived.archived);
  await db.query("UPDATE research SET model_allowed=false WHERE market='US'");
  assert.equal((await freezeSource(db,marker)).ok,false);
  await db.query("UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs,0,reason}',to_jsonb('변경'::text)) WHERE market='KR'");
  assert.equal((await freezeSource(db,kr.marker)).ok,false);
  assert.equal((await db.query('SELECT FROM orders')).rowCount,0);
}));
