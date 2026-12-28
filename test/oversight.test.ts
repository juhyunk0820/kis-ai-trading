import {inDatabase,skip} from './support/ontology.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {seedShadow} from './support/shadow-fixture.ts';
import {oversight,oversightLines} from '../src/oversight.ts';
import {qualityApi} from '../src/quality-api.ts';
import {tickQualityJobs,jobState} from '../src/quality-jobs.ts';

test('owner review links immutable close and weekly checks, isolated failures and cumulative fills',{skip},()=>inDatabase(async c=>{
  const now=new Date('2026-12-08T21:30Z');
  const window={market:'US' as const,period:'2026-12-08'};
  await seedShadow(c,'US',window.period);
  await c.query(`INSERT INTO worker_state(key,value,updated_at) VALUES ('plan-KR-2026-12-07','{}','2026-12-07T00:00Z');
    INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,filled,status,trading_date,created_at,updated_at,broker_id)
      VALUES('o-1','US','EXAMPLE','NAS','sell',5,20,2,'partial','2026-12-08','2026-12-08T16:00Z','2026-12-08T17:00Z','private-ticket');
    UPDATE ax_job_schedule SET checked_through='2026-12-08T21:29Z'`);
  const first=await oversight(now);
  assert.deepEqual(first.coverage.map(m=>m.value),['0 / 20회','1 / 20회','대상 미확인','0 / 1건']);
  assert.match(first.coverage[1].note,/실행·원본 미확인/);
  assert.match(first.coverage[3].note,/NVDA 1일 종목 종가 미확인/);
  assert.equal(first.unresolved?.[0]?.status,'partial');
  assert(!JSON.stringify(first).includes('private-ticket'));
  assert.deepEqual(await oversight(now),first);
  assert.equal((await qualityApi('oversight','POST',{})).status,405);
  assert.equal((await qualityApi('oversight','GET',{})).status,200);
  const weekly=await oversightLines({period:'2026-12-07',market:'ALL'},now);
  assert.match(weekly.join(' '),/원본 미확인.*order:o-1/);
  const close=await oversightLines(window,now);
  assert.doesNotMatch(close.join(' '),/국내/);
  await Promise.all([tickQualityJobs(now),tickQualityJobs(now)]);
  const state=await jobState();
  assert.equal(state.jobs.length,1);
  assert.match(state.jobs[0].result.lines.join(' '),/미해결 대사.*EXAMPLE/);
  await tickQualityJobs(now);
  assert.equal((await c.query('SELECT * FROM ax_job_results')).rowCount,1);

  // Remove a dependency inside this disposable schema. The failed query must not
  // poison subsequent reads, block the stop control, or induce a replacement order.
  await c.query('ALTER TABLE ai_payloads RENAME TO unavailable_payloads');
  const failed=await oversight(now);
  assert.equal(failed.coverage[0].value,'조회 실패');
  assert.equal(failed.unresolved?.length,1);
  await c.query(`UPDATE settings SET halted=true;
    UPDATE orders SET filled=5,status='filled',updated_at='2026-12-08T22:00Z' WHERE id='o-1'`);
  const later=new Date('2026-12-08T22:05Z');
  assert.deepEqual((await oversight(later)).unresolved,[]);
  assert.equal((await oversight(now)).unresolved?.length,1);
  await c.query('ALTER TABLE unavailable_payloads RENAME TO ai_payloads');
  assert.deepEqual((await oversight(later)).coverage,first.coverage);
  assert.equal((await c.query('SELECT halted FROM settings')).rows[0].halted,true);
  assert.equal((await c.query('SELECT * FROM orders')).rowCount,1);
  assert.equal((await c.query('SELECT * FROM ai_calls')).rowCount,1);
  await c.query('UPDATE research SET model_allowed=false');
  assert.equal((await oversight(later)).coverage[1].state,'warning');
  await c.query(`UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs}','[null]'::jsonb)`);
  const corrupt=await oversight(later);
  assert.match(corrupt.coverage[1].note,/원본 미확인/);
  assert.equal(corrupt.coverage[0].value,'0 / 20회');
  await tickQualityJobs(new Date('2026-12-09T03:00:00Z'));
  const recheck=(await jobState()).jobs.find((j:{market:string;pass:number})=>j.market==='US'&&j.pass===2);
  assert.equal(recheck?.status,'published');
  assert.match(recheck.result.lines.join(' '),/원본 미확인/);
  process.env.ONTOLOGY_DISABLED='1';
  try{assert.equal((await qualityApi('oversight','GET',{})).status,403);}
  finally{delete process.env.ONTOLOGY_DISABLED;}
}));
