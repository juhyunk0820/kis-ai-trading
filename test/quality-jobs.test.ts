import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
const ns='qualityjobs_'+randomUUID().replaceAll('-','');
if(connection){
  const url=new URL(connection);
  url.searchParams.set('options','-c search_path='+ns);
  process.env.DATABASE_URL=url.href;
}
process.env.APP_MODE='fixture';
const {qualitySlots,tickQualityJobs,jobState,updateJob}=await import('../src/quality-jobs.ts');

test('quality calendar · Korean close, American holiday, early close, DST, previous Seoul week and unresolved calendar',()=>{
  const window=(from:string,to:string)=>qualitySlots(new Date(from),new Date(to));
  const korean=window('2026-12-08T06:59Z','2026-12-08T12:30Z');
  assert.deepEqual(korean.map(s=>[s.market,s.pass,s.at.toISOString()]),[
    ['KR',1,'2026-12-08T07:00:00.000Z'],['KR',2,'2026-12-08T12:30:00.000Z']]);
  assert.equal(window('2026-11-26T18:00Z','2026-11-27T03:05Z').length,0);
  const early=window('2026-11-27T18:29Z','2026-11-28T00:00Z');
  assert.deepEqual(early.map(s=>[s.market,s.period,s.pass,s.at.toISOString()]),[
    ['US','2026-11-27',1,'2026-11-27T18:30:00.000Z'],['US','2026-11-27',2,'2026-11-28T00:00:00.000Z']]);
  assert.equal(window('2026-07-07T20:29Z','2026-07-07T20:30Z')[0].market,'US');
  const weekly=window('2026-12-06T21:59Z','2026-12-06T22:00Z');
  assert.deepEqual(weekly.map(s=>[s.kind,s.period]),[['weekly','2026-11-30']]);
  assert.deepEqual(window('2027-01-04T06:59Z','2027-01-04T12:30Z').map(s=>[s.market,s.at.toISOString()]),[
    ['KR','2027-01-04T07:00:00.000Z'],['KR','2027-01-04T12:30:00.000Z']]);
  assert.equal(window('2027-11-18T11:59Z','2027-11-18T12:00Z')[0].unknown,true);
});

test('quality job · catch up once, fenced resume, revision deduplication and manual controls',{skip:!connection},async()=>{
  const pool=new pg.Pool({connectionString:connection});
  await pool.query('CREATE SCHEMA '+ns);
  const {db,initDb}=await import('../src/db.ts');
  try{
    assert.equal((await db.query('SELECT current_schema() AS ns')).rows[0].ns,ns);
    await initDb();await initDb();
    await db.query("UPDATE ax_job_schedule SET checked_through='2026-12-06T21:59Z'");
    const now=new Date('2026-12-08T07:00Z');
    await Promise.all([tickQualityJobs(now),tickQualityJobs(now)]);
    const all=await jobState();
    assert.equal(all.jobs.length,6);
    assert.ok(all.jobs.every((j:{status:string;attempts:number})=>j.status==='published'&&j.attempts===1),JSON.stringify(all.jobs));
    const one=all.jobs[0];
    assert.equal(one.period,'2026-12-08');
    assert.equal(one.result.revision,1);
    await db.query("UPDATE ax_jobs SET status='running',stage='summarized',lease_until='2026-12-08T06:59Z' WHERE id=$1",[one.id]);
    await tickQualityJobs(now);
    assert.equal((await jobState()).jobs[0].attempts,2);
    await updateJob({action:'recheck',id:one.id});
    await assert.rejects(updateJob({action:'recheck',id:one.id}));
    await tickQualityJobs(now);
    assert.equal((await db.query('SELECT * FROM ax_job_results')).rowCount,4);
    assert.equal((await db.query("SELECT * FROM app_events WHERE kind='ai.quality_check'")).rowCount,4);
    await db.query("UPDATE ax_jobs SET status='failed' WHERE id=$1",[one.id]);
    await updateJob({action:'resume',id:one.id});
    await tickQualityJobs(now);
    assert.equal((await jobState()).jobs[0].status,'published');
    await updateJob({action:'schedule',enabled:false,expectedRevision:0});
    await assert.rejects(updateJob({action:'schedule',enabled:true,expectedRevision:0}));
    await assert.rejects(updateJob({action:'recheck',id:one.id}));
    await tickQualityJobs(new Date('2026-12-09T07:01Z'));
    assert.equal((await jobState()).jobs.length,6);
    await updateJob({action:'schedule',enabled:true,expectedRevision:1});
    assert.equal((await jobState()).enabled,true);
    for(const name of ['orders','ai_calls','ai_cost_reservations'])assert.equal((await db.query('SELECT * FROM '+name)).rowCount,0);
    // Synthetic cumulative observations only. No order writer or provider is called.
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,reason,source)
      VALUES('test-c','US','FAKE','Fixture','NAS','2026-12-08','buy','test','preopen');
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,status,trading_date,created_at,updated_at,broker_id)
      VALUES('test-o','test-c','US','FAKE','NAS','buy',5,10,2,'partial','2026-12-08','2026-12-08T15:00Z','2026-12-08T16:00Z','fixture');
      UPDATE ax_job_schedule SET checked_through='2026-12-08T21:29Z'`);
    await tickQualityJobs(new Date('2026-12-08T21:30Z'));
    assert.match((await jobState()).jobs[0].result.lines.join(' '),/2\/5주 체결 · 3주 최종 상태 미확인/);
    await db.query("UPDATE orders SET status='cancelled',updated_at='2026-12-08T22:00Z' WHERE id='test-o'");
    await tickQualityJobs(new Date('2026-12-09T03:00Z'));
    const revised=(await jobState()).jobs[0];
    assert.equal(revised.result.revision,2);
    assert.match(revised.result.lines.join(' '),/2\/5주 체결 · 3주 취소 확인/);
    assert.equal((await db.query("SELECT count(*) n FROM orders")).rows[0].n,'1');
  }finally{
    await db.end();
    await pool.query('DROP SCHEMA '+ns+' CASCADE');
    await pool.end();
  }
});
