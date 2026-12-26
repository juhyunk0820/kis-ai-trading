import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('예약 동시성, 자정 이월, 경고·차단, 임베딩과 별도 실험 승인', {skip:!connection}, async ()=>{
  const schema='budget_'+randomUUID().replaceAll('-','');
  const admin=new pg.Client({connectionString:connection});
  await admin.connect();
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(connection!);
  url.searchParams.set('options','-c search_path='+schema);
  process.env.DATABASE_URL=url.href;
  process.env.APP_MODE='fixture';
  const {db,initDb}=await import('../src/db.ts');
  try{
    assert.equal((await db.query('SELECT current_schema() AS ns')).rows[0].ns,schema);
    await initDb(); await initDb();
    const {reserveCost,settleCost,setBudget,getBudgets}=await import('../src/quality-budget.ts');
    const request=(requestId:string,role='report')=>({role,model:'sample',inputUpper:500000,outputUpper:100000,requestId});
    const current=async(role='report',scope='operation')=>(await getBudgets()).roles.find(v=>v.role===role&&v.scope===scope)!;
    const policy={limitUsd:1,policy:'block',expectedRevision:0};
    const read=async()=>Number((await db.query("SELECT count(*) FROM app_events WHERE kind='ai.budget'")).rows[0].count);
    assert.deepEqual(await reserveCost(request('uncapped')),{uncapped:true});
    assert.equal((await current()).calls,0);
    await assert.rejects(setBudget('report',{...policy,limitUsd:null}),{status:422});
    await setBudget('report',policy);
    await assert.rejects(setBudget('report',policy),{status:409});
    await db.query(`INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m)
      VALUES('sample',1,0.5,4),('embedding',1,0.5,0)`);
    await assert.rejects(reserveCost({...request('exact'),model:'sample-other'}),{status:429});
    const calls=await Promise.allSettled(['a','b'].map(id=>reserveCost(request(id))));
    assert.equal(calls.filter(r=>r.status==='fulfilled').length,1);
    const id=calls[0].status==='fulfilled'?'a':'b';
    assert.equal((await current()).reservedUsd,0.9);
    await assert.rejects(reserveCost(request(id)),{status:409});
    const events=await read();
    await assert.rejects(reserveCost(request('again')),{status:429});
    assert.equal(await read(),events);
    await settleCost(id,null);
    assert.equal((await current()).heldUsd,0.9);
    await db.query('UPDATE ai_cost_reservations SET day=day-1 WHERE request_id=$1',[id]);
    assert.equal((await current()).calls,0);
    await assert.rejects(reserveCost(request('over-midnight')),{status:429});
    await settleCost(id,{inputTokens:200000,outputTokens:0});
    assert.equal((await current()).heldUsd,0);
    assert.equal((await current()).spentUsd,0);
    await reserveCost(request('new'));
    await settleCost('new',{inputTokens:200000,cachedTokens:100000,outputTokens:10000});
    await settleCost('new',null);
    assert.equal((await current()).spentUsd,0.19);
    await setBudget('knowledge',{...policy,policy:'warn',limitUsd:.1});
    await reserveCost({...request('embed','knowledge'),outputUpper:0,model:'embedding'});
    await settleCost('embed',{inputTokens:200000,outputTokens:0});
    assert.equal((await current('knowledge')).spentUsd,.2);
    await reserveCost({...request('unknown','knowledge'),outputUpper:0,model:'unpriced'});
    await settleCost('unknown',{inputTokens:200000,outputTokens:0});
    assert.equal((await current('knowledge')).unknown,1);

    const experimentId=randomUUID();
    const trial=(id:string)=>({...request(id),experimentId});
    await assert.rejects(reserveCost(trial('unauthorized')),{status:403});
    const {priceRevision}=await import('../src/quality-grants.ts');
    await db.query(`INSERT INTO ax_experiment_grants
      (id,mode,role,models,scope,dataset_rev,price_rev,request_key,expires_at,max_calls,max_usd,status)
      VALUES($1,'fixture','report',ARRAY['sample'],'report','test',$2,'test',now()+interval '1 hour',2,1,'approved')`,
      [experimentId,await priceRevision(['sample'])]);
    await reserveCost(trial('trial-1'));
    assert.equal((await current('report','experiment')).reservedUsd,.9);
    assert.equal((await current()).spentUsd,.19);
    await assert.rejects(reserveCost(trial('over-limit')),{status:429});
    await settleCost('trial-1',{inputTokens:50000,outputTokens:0});
    await reserveCost(trial('trial-2'));
    await settleCost('trial-2',{inputTokens:10000,outputTokens:0});
    await assert.rejects(reserveCost(trial('over-count')),{status:429});
  }finally{
    await db.end();
    await admin.query('DROP SCHEMA '+schema+' CASCADE');
    await admin.end();
  }
});
