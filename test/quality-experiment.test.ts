import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
const schemaName='experiment_'+randomUUID().replaceAll('-','');
process.env.APP_MODE=connection?'paper':'fixture';
if(connection){
  const isolated=new URL(connection);
  isolated.searchParams.set('options','-c search_path='+schemaName);
  process.env.DATABASE_URL=isolated.href;
}
const dir=connection?await mkdtemp(join(tmpdir(),'experiment-')):'';
process.env.DATA_DIR=dir;
const {reportSimulation,executeGrant,simulateReports}=await import('../src/quality-experiment.ts');

test('보고서 모사는 입력을 고정하고 정정 전 누적량과 주문량 혼동을 검출한다',()=>{
  const rows=reportSimulation();
  assert.equal(rows.length,12);
  assert.deepEqual(rows.filter(r=>!r.pass).map(r=>r.id),['R02','R05']);
  for(const r of rows) {
    assert.equal(r.calls,0);
    assert.equal(r.costUsd,0);
    assert.ok(r.claims.length>0);
    assert.equal(rows.find(t=>t.id===r.id&&t.arm!==r.arm)?.inputHash,r.inputHash);
  }
});

test('독립 합성 DB와 모사 전송만 이용해 단일 호출·승인 재사용·장애 중단을 검사한다',{skip:!connection},async t=>{
  // Never send to a provider, even if a regression removes the grant condition.
  const sent:Record<string,unknown>[]=[];
  let fail=false;
  const {questionList,questionInput}=await import('../src/quality-cases.ts');
  const {resolveEvidence}=await import('../src/quality-evidence.ts');
  const {reportInput}=await import('../src/quality-report.ts');
  const seen:string[]=[];
  // Canned responses belong solely to the fake transport. Check the independent
  // request first and inject one candidate regression per suite afterwards.
  const replies=JSON.parse(await readFile(new URL('../eval/ax-answers.json',import.meta.url),'utf8'));
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    sent.push(body);
    if(fail) throw Error('secret error detail');
    assert.equal(body.tools,undefined);
    const input=JSON.parse(body.input);
    const second=body.model==='fake-2';
    let output;
    if(input.id){
      assert.deepEqual(input,reportInput(input.id));
      seen.push(input.id);
      const pair=(field:string,value:string,unit:string)=>({field,value,unit,ref:
        (['R02','R05'].includes(input.id)?input.sources[1]:input.sources[0]).ref});
      const reports:Record<string,unknown>={
        R01:[pair('tradingDay','2026-12-07','date'),pair('close','3025.50','point')],
        R02:[pair('accepted','5','주'),pair('filled','2','주'),pair('remaining','3','주'),pair('final','미확인','status')],
        R03:[pair('nav','10000000','KRW'),pair('foreignWeight','25.00','%')],
        R04:[pair('valuation','1234.50','USD'),pair('converted','미확인','KRW')],
        R05:[pair('filled',second?'4':'3','주')],
        R06:[pair('headline','합성기업 설비 점검 일정 공개','text')],
      };
      output={asOf:input.asOf,claims:reports[input.id]};
    }else{
      const id=questionList().find(q=>q.question===input.question)!.id;
      const q=questionInput(id);
      assert.equal(q.access,'owner');
      assert.deepEqual(input,{question:q.question,asOf:q.asOf,cutoff:q.cutoff,records:resolveEvidence(q).delivered});
      seen.push(id);
      const {expect,claims}=structuredClone(replies.find((row:{id:string})=>row.id===id));
      if(id==='Q01'&&second)claims[0].value='의도적으로 틀린 값';
      output={expect,claims};
    }
    return Response.json({model:body.model+'-resolved',status:'completed',usage:{input_tokens:3,output_tokens:4},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(output)}]}]});
  });
  await writeFile(join(dir,'credentials.json'),JSON.stringify({mode:'paper',openai:{apiKey:'fixture-only',model:'fake'}}));
  const admin=new pg.Client({connectionString:connection});
  await admin.connect();
  await admin.query('CREATE SCHEMA '+schemaName);
  const {db,initDb}=await import('../src/db.ts');
  try{
    assert.equal((await db.query('SELECT current_schema() AS ns')).rows[0].ns,schemaName);
    await initDb();
    await import('../src/ai-roles.ts');
    await db.query(`INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m)
      VALUES('fake',1,0.5,4),('fake-2',1,0.5,4)`);
    const {approveGrant}=await import('../src/quality-grants.ts');
    const grant=(scope:string)=>approveGrant({scope,models:scope==='smoke'?['fake']:['fake','fake-2'],
      requestKey:randomUUID(),confirm:'유료 합성 시험 승인',maxCalls:scope==='smoke'?1:scope==='ax'?56:12,maxUsd:1});
    const read=async(id:string)=>(await db.query('SELECT summary FROM ax_eval_runs WHERE id=$1',[id])).rows[0].summary;
    const key=randomUUID();
    const simulation=await simulateReports(key);
    assert.equal(await simulateReports(key),simulation);
    assert.equal((await read(simulation)).eligible,false);
    assert.equal(sent.length,0);

    const smoke=await grant('smoke');
    const [first,duplicate]=await Promise.allSettled([executeGrant(smoke.id),executeGrant(smoke.id)]);
    const successful=[first,duplicate].filter(x=>x.status==='fulfilled');
    assert.equal(successful.length,1);
    const run=await read(successful[0].value);
    assert.equal(run.eligible,false);
    assert.equal(run.a.pass,1);
    assert.deepEqual(run.resolvedModels,[['fake-resolved']]);
    assert.equal(sent.length,1);
    assert.ok(!Object.hasOwn(sent[0],'tools'));
    assert.doesNotMatch(String(sent[0].input),/fixture-only|3042\.35|expected|index-08|3025\.50/);
    assert.equal(JSON.parse(String(sent[0].input)).id,'R01');

    for(const [scope,n,wrong] of [['report',12,'R05'],['ax',56,'Q01']] as const){
      const before:number=sent.length;
      const comparison=await read(await executeGrant((await grant(scope)).id));
      assert.equal(sent.length-before,n);
      assert.equal(comparison.complete,true);
      assert.equal(comparison.eligible,false);
      assert.equal(comparison.a.pass,scope==='report'?6:30);
      assert.equal(comparison.b.pass,comparison.a.pass-1);
      assert.deepEqual(comparison.regressions,[wrong]);
      assert.ok(comparison.reviewBlocks.includes('개별 문항 회귀'));
      assert.equal(comparison.a.calls+comparison.b.calls,n);
      assert.equal(comparison.a.denied,scope==='ax'?2:0);
      assert.deepEqual(comparison.resolvedModels,[['fake-resolved'],['fake-2-resolved']]);
    }
    assert.equal(seen.some(id=>['Q12','Q22'].includes(id)),false);

    fail=true;
    const pair=await grant('report');
    const stopped=await read(await executeGrant(pair.id));
    assert.equal(stopped.eligible,false);
    assert.equal(stopped.complete,false);
    assert.equal(stopped.a.unpriced,1);
    assert.equal(sent.length,70);
    await assert.rejects(executeGrant(pair.id));
    assert.equal(sent.length,70);
    const outcomes=await db.query('SELECT result FROM ax_eval_attempts');
    assert.doesNotMatch(JSON.stringify(outcomes.rows),/secret error detail|fixture-only|의도적으로 틀린 값/);
    assert.ok(outcomes.rows.some(({result:r})=>r.id==='Q01'&&r.arm==='A'&&r.claims.length===4));
    assert.ok(outcomes.rows.some(({result:r})=>r.id==='Q01'&&r.arm==='B'&&r.claims.length===3));
    assert.ok(outcomes.rows.some(({result:r})=>r.id==='R01'&&r.calls===1&&r.claims.length===2));
    for(const table of ['orders','reports','ai_calls','chat_actions','ai_assignment_history'])
      assert.equal((await db.query('SELECT 1 FROM '+table+' LIMIT 1')).rowCount,0);
  }finally{
    await db.end();
    await admin.query('DROP SCHEMA '+schemaName+' CASCADE');
    await admin.end();
    await rm(dir,{recursive:true,force:true});
  }
});
