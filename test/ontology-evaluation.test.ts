import {skip,inDatabase} from './support/ontology.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadEvaluationData} from '../src/evaluation-data.ts';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';
import {publishEvaluation} from '../src/evaluation-store.ts';
import {linkOutcomes,scoreOutcomes} from '../src/evaluation.ts';

test('paper trace requires exact committed decision and latest observation at publication cutoff',{skip},async t=>{
  const root=await mkdtemp(join(tmpdir(),'paper-evaluation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.APP_MODE='paper';
  process.env.DATA_DIR=root;
  await writeFile(join(root,'credentials.json'),JSON.stringify({mode:'paper',kis:{account:'fixture',product:'example'}}));
  const {decisionLineage}=await import('../src/ontology-lineage.ts');
  await inDatabase(async db=>{
    const seed=syntheticEvaluation();
    const r=seed.runs[0],market=r.market,day=r.day;
    const event={...r,selectedAt:'2026-11-02T14:03:00Z',inputs:[{...r.inputs[1],ref:'S1',closeDay:'2026-10-30'}]};
    await db.query("INSERT INTO worker_state(key,value,updated_at) VALUES ($1,'{}',$2)",[r.marker,r.decidedAt]);
    await db.query('INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES ($1,$2,$3,$4,$5)',
      [r.marker,market,day,event,r.decidedAt]);
    await db.query(`INSERT INTO candidates(id,market,symbol,exchange,name,side,quantity,price,reason,evidence,origin,source,trading_date,created_at)
      VALUES ('AAPL','US','AAPL','NASD','애플','sell',2,202,'보유 비중 축소','["demo:daily"]','strategy','preopen','2026-11-02','2026-11-02 14:12Z');
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,trading_date,created_at,updated_at,
        status,cost_basis,filled_amount,filled,broker_id)
      VALUES ('O','AAPL','US','AAPL','NASD','sell',2,202,'2026-11-02','2026-11-02 14:31Z','2026-11-02 14:33Z',
        'partial',215,202,1,'broker-private');
      UPDATE orders SET filled=2,filled_amount=404,status='filled',updated_at='2026-11-02 14:35Z';`);
    const input={...seed,...await loadEvaluationData(db,seed.asOf),prices:seed.prices,mode:'paper' as const};
    const result=scoreOutcomes(input,linkOutcomes(input));
    const sale=result.records[0];
    assert.equal(sale.realized,-26);
    assert.equal(sale.executionState,'filled');
    assert.doesNotMatch(JSON.stringify(result),/broker-private/);
    await publishEvaluation(join(root,'evaluations','paper'),input,result);
    const read=()=>decisionLineage(db,sale.decisionRef!,new Date(seed.asOf));
    const trace=await read();
    assert.equal(trace?.execution.status,'filled');
    assert.equal(trace?.execution.receipt,true);
    assert.equal(trace?.execution.observations[0].ref,sale.order?.observationRef);
    assert.equal(trace?.execution.filled,2);
    assert.equal(trace?.outcome?.rows[0].mark,sale.levels[0].mark);
    await db.query("UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs,0,reason}',to_jsonb('교체'::text))");
    assert.equal((await read())?.outcome,null,'same ID, model and strategy cannot prove same original');
    await db.query('UPDATE evaluation_runs SET event=$1',[event]);
    await db.query("UPDATE orders SET filled=1,filled_amount=202,status='partial',updated_at='2026-11-02 14:35Z'");
    assert.equal((await read())?.outcome,null,'a corrected observation requires a fresh evaluation');
  });
});
