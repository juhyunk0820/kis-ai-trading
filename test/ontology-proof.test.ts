import {skip,inDatabase} from './support/ontology.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {EvaluationCapture} from '../src/strategy.ts';

test('isolated paper: proof, decision API, partial fill, rollback, rebuild and immediate withdrawal',{skip},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'paper-proof-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  process.env.APP_MODE='paper';
  process.env.DATA_DIR=dir;
  await writeFile(join(dir,'credentials.json'),JSON.stringify({mode:'paper',kis:{account:'fixture',product:'example'}}));
  const {delivery}=await import('../src/ontology-proof.ts');
  const {syncEditions}=await import('../src/ontology-editions.ts');
  const {replayHash}=await import('../src/model.ts');
  const {ontologyApi}=await import('../src/ontology-api.ts');
  const {refreshOntology}=await import('../src/ontology-worker.ts');
  const {planHealth}=await import('../src/ontology-plan.ts');
  await inDatabase(async db=>{
  const day='2025-03-14',market='US',closeDay='2025-03-13',model='test';
  const stamp=(m:string)=>'2025-03-14T13:'+m+':00Z';
  const stock={ref:'S1',symbol:'AAPL',company:'애플',close:100,closeDay,held:0,estimatedCashShares:0,
    brokerBuyableShares:8,afterExchangeShares:8,buyingPowerCheckedAt:stamp('06')};
  const basket={budgetUsd:800,cashKrw:1120000,cashUsd:0,exchangeRate:1400,checkedAt:stamp('06')};
  const input={market,day,news:[{id:'N',title:'시험 기사'}],articles:[],inputs:[stock],buyingPower:{...basket,cashCurrency:'USD'}};
  const event:EvaluationCapture & {marketCutoff:string}={
    marker:'plan-US-'+day,market,day,marketCutoff:stamp('01'),selectedAt:stamp('02'),decidedAt:stamp('11'),
    call:{callId:'1',traceId:'trace',model,resolvedModel:model,promptHash:'012345678901',promptVersion:'session_candidates@012345678901',
      inputHash:replayHash(input),requestedAt:stamp('08'),respondedAt:stamp('10')},
    strategyVersion:1,strategyHash:'hash',invalidHolds:0,holdReasons:{buy:'',sell:''},
    basket:{...basket},inputs:[{...stock,name:'애플',kind:'buy',buyable:8,afterExchangeQuantity:8,exchange:'NASD',rank:1,side:'buy',reason:'test',quantity:5,
      limitPct:0,price:100,effectiveQuantity:5,candidateId:'C',gate:null,blocked:null,
      evidence:['N'],previousClose:99,changePct:1,volume:200}]
  };
  const request={model,input,instructions:'test',text:{format:{schema:{},name:'session_candidates'}}};
  const query=()=>delivery(db,event);
  assert.equal((await query()).status,'missing');
  await db.query(`INSERT INTO ai_calls(id,role,task,model,ok,ms,trace_id,prompt_version)
    VALUES(1,'preopen','session_candidates','test',true,1,'trace','session_candidates@012345678901');
    INSERT INTO prompt_versions(id,task,hash,instructions,schema)
      VALUES('session_candidates@012345678901','session_candidates','012345678901','test','{}');
    INSERT INTO research(id,title,market,summary,as_of,received_at,model_allowed)
      VALUES('N','시험 기사','WORLD','test','2025-03-14T12:00Z','2025-03-14T12:59Z',true);
    INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
      VALUES('US','stock','AAPL','2025-03-13',1,'2025-03-13T20:00Z','2025-03-13T20:01Z',100,'example','adjusted'),
            ('US','stock','AAPL','2025-03-13',2,'2025-03-13T20:00Z','2025-03-14T13:04Z',102,'example','adjusted')`);
  await db.query(`INSERT INTO ai_payloads(call_id,request,response) VALUES(1,$1,'{"status":"completed"}')`,[request]);
  await syncEditions(db);
  const proof=await query();
  assert.equal(proof.status,'verified');
  assert.equal(proof.items[0].buyable,8);
  assert.equal(proof.docs[0].path,'input.news[0]');
  assert.match(proof.docs[0].edition!,/^edition:/);
  event.inputs[0].buyable=100;
  assert.equal((await query()).status,'mismatch');
  event.inputs[0].buyable=8;
  event.inputs[0].afterExchangeQuantity=9;
  assert.equal((await query()).status,'mismatch');
  event.inputs[0].afterExchangeQuantity=8;
  event.basket!.cashUsd=800;
  assert.equal((await query()).status,'mismatch');
  event.basket!.cashUsd=0;
  event.marketCutoff='2025-03-14T12:58:00Z';
  assert.equal((await query()).status,'mismatch');
  event.marketCutoff=stamp('01');
  await db.query("INSERT INTO worker_state(key,value) VALUES($1,'{}')",[event.marker]);
  await db.query('INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,$2,$3,$4)',[event.marker,market,day,event]);
  await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,source,created_at)
    VALUES('C','US','AAPL','애플','NASD','2025-03-14','buy',5,100,'test','preopen','2025-03-14T13:12Z');
    INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date,created_at,updated_at)
    VALUES('O','C','US','AAPL','NASD','buy',5,100,'open','2025-03-14','2025-03-14T13:30Z','2025-03-14T13:30Z');
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled) VALUES
      ('app','O','2025-03-14T13:31Z','partial',2),('app','O','2025-03-14T13:32Z','filled',5)`);
  const params=new URLSearchParams({ref:'decision:'+event.marker+':S1',outcomeAsOf:stamp('31')});
  const read=async()=>{
    const response=await ontologyApi('decision',params,true,'GET');
    assert.equal(response.status,200);
    assert.ok('execution' in response.body);
    return response.body;
  };
  const ledger=async()=>(await db.query(`SELECT (SELECT count(*) FROM ai_calls) calls,(SELECT count(*) FROM orders) orders,
    (SELECT count(*) FROM report_order_states) states,(SELECT count(*) FROM evaluation_runs) captures`)).rows[0];
  const before=await ledger();
  await refreshOntology();
  const d=await read();
  assert.equal(d.delivery,'verified');
  assert.equal(d.citation,'unsupported');
  assert.equal(d.sent?.buyable,8);
  assert.equal(d.power?.basket?.cashUsd,0);
  assert.equal(d.execution.filled,2);
  assert.equal(d.documents[0].edition,proof.docs[0].edition);
  assert.equal((await planHealth(db))[0].verified,1);
  const health=await ontologyApi('ontology-health',new URLSearchParams(),true,'GET');
  assert.ok('stats' in health.body);
  assert.equal(health.body.stats.candidateCount,1);
  assert.equal(health.body.stats.missingCandidates,0);
  try{
    process.env.ONTOLOGY_DISABLED='1';
    assert.equal(await refreshOntology(),undefined);
    assert.equal((await ontologyApi('decision',params,true,'GET')).status,404);
  }finally{delete process.env.ONTOLOGY_DISABLED}
  await db.query('DELETE FROM ontology_receipts; DELETE FROM ontology_decisions');
  await refreshOntology();await refreshOntology();
  assert.deepEqual(await read(),d);
  assert.equal((await db.query('SELECT FROM ontology_request_items')).rowCount,2);
  params.set('outcomeAsOf',stamp('32'));
  assert.equal((await read()).execution.filled,5);
  assert.deepEqual(await ledger(),before);
  const times:number[]=[];
  for(let i=0;i<20;i++){
    const start=performance.now();
    await read();times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  t.diagnostic('paper decision detail (20 warm reads) p50='+times[9].toFixed(1)+'ms p95='+times[18].toFixed(1)+'ms');
  await db.query("UPDATE research SET model_allowed=false");
  assert.equal((await planHealth(db))[0].verified,0);
  assert.equal((await read()).delivery,'restricted');
  assert.equal((await read()).documents.length,0);
  await refreshOntology();
  assert.equal((await db.query('SELECT FROM ontology_request_items')).rowCount,0);
  assert.deepEqual(await ledger(),before);
  assert.deepEqual(await query(),{status:'restricted',docs:[],items:[]});
  await db.query("UPDATE ai_payloads SET request=jsonb_set(request,'{input,inputs,0,close}','999')");
  assert.equal((await query()).status,'mismatch');
  });
});
