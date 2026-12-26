import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
const schema='assign_'+randomUUID().replaceAll('-','');
if(connection){
  const url=new URL(connection);
  url.searchParams.set('options','-c search_path='+schema);
  process.env.DATABASE_URL=url.href;
}
process.env.APP_MODE='paper';
process.env.DATA_DIR=join(tmpdir(),randomUUID());
test('읽기 및 평가서만 허용하고 오너 확인 문구와 비교 키를 검사한다',async()=>{
  const {managedTask,changeAssignment}=await import('../src/quality-assignment.ts');
  for(const task of ['session_candidates','ax_answer','daily_report_analysis','__proto__'])assert.equal(managedTask(task),false);
  for(const task of ['ax_read','portfolio_report'])assert.equal(managedTask(task),true);
  const invalid={task:'ax_read',action:'promote',confirm:'모델 적용',revision:'a'.repeat(64),requestKey:randomUUID()};
  for(const variant of [{},{runId:randomUUID(),task:'ax_answer'},{runId:randomUUID(),confirm:''}])
    await assert.rejects(changeAssignment({...invalid,...variant}),{status:422});
});

test('승인 판 고정, 역할·단가 변경 충돌, 중복 복구 방지, 업무별 실패 알림', {skip:!connection}, async()=>{
  const {db,initDb}=await import('../src/db.ts');
  const {assignmentSnapshot,changeAssignment,changeRole,assignmentState,assignmentFailed,assignedModel}=await import('../src/quality-assignment.ts');
  const {priceRevision}=await import('../src/quality-grants.ts');
  const {setVersion}=await import('../src/quality-cases.ts');
  const {reportSetVersion}=await import('../src/quality-report.ts');
  const admin=new pg.Client({connectionString:connection});
  await admin.connect();
  await admin.query('CREATE SCHEMA '+schema);
  try{
    assert.equal((await db.query('SELECT current_schema() AS ns')).rows[0].ns,schema);
    await initDb();await initDb();
    const models=['model-a','model-b'];
    await db.query(`INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m) VALUES('model-a',1,0,4),('model-b',1,0,3)`);
    for(const task of ['ax_read','portfolio_report'] as const){
      const role=task==='ax_read'?'supervisor':'report';
      const scope=task==='ax_read'?'ax':'report';
      const dataset=task==='ax_read'?setVersion:reportSetVersion;
      await changeRole(role,models[0],(await assignmentSnapshot(task)).revision);
      const initial=await assignmentSnapshot(task);
      const grantId=randomUUID(),runId=randomUUID();
      const priceRev=await priceRevision(models);
      const req={task,action:'promote',revision:initial.revision,requestKey:randomUUID(),runId,confirm:'모델 적용'};
      const summary={grantId,models,task,eligible:true,complete:true,assignmentRevision:initial.revision,priceRev};
      await db.query(`INSERT INTO ax_eval_runs(id,mode,scenario,dataset_rev,summary,request_key)
        VALUES($1,'paper',$2,$3,$4,$5)`,[runId,'model-'+scope,dataset,summary,grantId]);
      await assert.rejects(changeAssignment(req),{status:409});
      await db.query(`INSERT INTO ax_experiment_grants
        (id,mode,role,models,scope,dataset_rev,price_rev,request_key,expires_at,max_calls,max_usd,status,claimed_at)
        VALUES($1,'paper',$2,$3,$4,$5,$6,$7,now()+interval '1 hour',56,1,'completed',now())`,[grantId,role,models,scope,dataset,priceRev,randomUUID()]);
      await db.query("UPDATE ai_prices SET output_per_m=5 WHERE model='model-a'");
      await assert.rejects(changeAssignment(req),{status:409});
      await db.query("UPDATE ai_prices SET output_per_m=4 WHERE model='model-a'");
      const results=await Promise.allSettled([changeAssignment(req),changeAssignment({...req,requestKey:randomUUID()})]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      if(results[0].status==='fulfilled')await changeAssignment(req);
      const active=await assignmentSnapshot(task);
      assert.equal(active.canRollback,true);
      assert.equal(await assignedModel(task,'fallback'),models[1]);
      assert.equal((await assignmentState()).history.filter(h=>h.task===task&&h.action==='promote').length,1);
      await assert.rejects(changeRole(role,'model-c',initial.revision),{status:409});
      await assignmentFailed(task,models[1]);await assignmentFailed(task,models[1]);
      assert.ok((await assignmentSnapshot(task)).issue);
      assert.equal((await db.query("SELECT 1 FROM app_events WHERE kind='ai.assignment' AND severity='warning' AND data->>'task'=$1",[task])).rowCount,1);
      const rollback={task,action:'rollback',revision:active.revision,requestKey:randomUUID(),confirm:'이전 버전 복구'};
      if(task==='ax_read'){
        await changeAssignment(rollback);await changeAssignment(rollback);
        assert.equal(await assignedModel(task,'other'),models[0]);
        await assert.rejects(changeAssignment({...rollback,requestKey:randomUUID()}),{status:409});
      }else{
        await db.query('UPDATE report_policy SET version=version+1');
        assert.equal((await assignmentSnapshot(task)).canRollback,false);
        await assert.rejects(changeAssignment(rollback),{status:409});
      }
      const beforeCard=await assignmentSnapshot(task);
      await changeRole(role,'model-c',beforeCard.revision,'card-'+task);
      await changeRole(role,'model-c',beforeCard.revision,'card-'+task);
      assert.equal(await assignedModel(task,'fallback'),'model-c');
      assert.equal((await assignmentSnapshot(task)).assigned,false);
    }
  }finally{
    await db.end();
    await admin.query('DROP SCHEMA '+schema+' CASCADE');
    await admin.end();
  }
});
