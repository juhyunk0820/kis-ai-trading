import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('owner quality storage · idempotent pair runs and isolated state', {skip:!connection},async()=>{
  const ns='q_'+randomUUID().replaceAll('-','');
  const pool=new pg.Pool({connectionString:connection});
  await pool.query('CREATE SCHEMA '+ns);
  const url=new URL(connection!);
  url.searchParams.set('options','-c search_path='+ns);
  process.env.DATABASE_URL=url.href;
  process.env.APP_MODE='fixture';
  const {db,initDb}=await import('../src/db.ts');
  try{
    await initDb();await initDb();
    const {qualityApi}=await import('../src/quality-api.ts');
    const call=(path:string,method='GET',data:Record<string,unknown>={})=>qualityApi(path,method,data);
    const request={kind:'simulation',requestKey:randomUUID()};
    const [first,other]=await Promise.all([call('runs','POST',request),call('runs','POST',request)]);
    assert.equal(first.status,200);assert.deepEqual(first,other);
    const result=first.body as any;
    assert.equal(result.attempts.length,60);
    assert.equal(result.summary.complete,true);
    assert.equal(result.summary.b.attempted,30);
    assert.equal(result.summary.b.costUsd,0);
    assert.deepEqual(await call('runs/'+result.id),first);
    assert.equal((await call('runs','POST',{...request,kind:'paid'})).status,422);
    assert.equal((await call('studies','POST',{study:{}})).status,422);
    assert.equal(((await call('runs')).body as any).runs.length,1);
    const reportRequest={kind:'reports',requestKey:randomUUID()};
    const report=await call('runs','POST',reportRequest);
    assert.equal(report.status,200);
    assert.deepEqual(await call('runs','POST',reportRequest),report);
    assert.equal((report.body as any).attempts.length,12);
    assert.ok(!(report.body as any).summary.eligible);
    assert.equal((await call('grants','POST',{})).status,403);
    assert.equal((await call('grants/'+randomUUID()+'/run','POST',{})).status,422);
    assert.equal((await call('assignments')).status,200);
    assert.equal((await call('budgets')).status,200);
    assert.deepEqual((await call('replay')).body,[]);
    const {citation}=await import('../src/quality-citations.ts');
    const {explicitRead}=await import('../src/ax.ts');
    assert.ok(explicitRead('[조회] 주문해 줘'));
    assert.ok(!explicitRead('보유 종목 조회 후 매수해 줘'));
    const prices=[{ref:'daily:KR:005930:2026-01-02',revision:1,close:50000,knownAt:'2026-01-02T07:00Z'},
      {ref:'daily:KR:005930:2026-01-02',revision:2,close:48000,knownAt:'2026-01-05T03:00Z'}];
    const proof=citation({id:'candidate:x',label:'합성',data:{decision:{cutoff:'2026-01-03T00:00Z'},knownThen:{closes:prices}}});
    assert.equal(proof.prices?.length,1);
    const message=(await db.query("INSERT INTO chat_messages(question,answer,sources,status) VALUES('test','ok','[]','answered') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO ax_claim_checks(mode,task,message_id,citations,issues,corrected) VALUES('fixture','ax_read',$1,$2,'{}',false)",[message,JSON.stringify([proof])]);
    await db.query("INSERT INTO price_revisions(market,kind,symbol,day,revision,close,observed_at,session_close,source,adjustment) VALUES('KR','stock','005930','2026-01-02',2,48000,'2026-01-05T03:00Z','2026-01-02T06:30Z','fake','adjusted')");
    const detail=(await call('checks/'+message)).body as any;
    assert.match(detail.then.join(' '),/50000/);
    assert.doesNotMatch(detail.then.join(' '),/48000/);
    assert.match(detail.now.join(' '),/48000.*종가 변경/);
    const schedule=(await call('jobs')).body as any;
    assert.equal(schedule.enabled,true);
    assert.equal((await call('jobs','POST',{action:'schedule',enabled:false,expectedRevision:schedule.revision})).status,200);
    assert.equal((await call('jobs','POST',{action:'schedule',enabled:true,expectedRevision:schedule.revision})).status,409);
    for(const table of ['orders','reports','ai_calls','chat_actions'])assert.equal((await db.query('SELECT 1 FROM '+table)).rowCount,0);
  }finally{
    await db.end();
    await pool.query('DROP SCHEMA '+ns+' CASCADE');
    await pool.end();
  }
});
