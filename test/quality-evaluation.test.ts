import {skip,inDatabase} from './support/ontology.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadEvaluationData} from '../src/evaluation-data.ts';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';
import {publishEvaluation} from '../src/evaluation-store.ts';
import {linkOutcomes,scoreOutcomes} from '../src/evaluation.ts';

test('closing check waits for same-call corrections and revised cumulative execution evidence',{skip},async t=>{
  const root=await mkdtemp(join(tmpdir(),'close-evaluation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.DATA_DIR=root;
  const {tickQualityJobs,jobState,updateJob}=await import('../src/quality-jobs.ts');
  await inDatabase(async db=>{
    const seed=syntheticEvaluation(),r=seed.runs[0];
    const event={...r,selectedAt:'2026-11-02T14:03:00Z',inputs:[{...r.inputs[1],ref:'S1',closeDay:'2026-10-30'}]};
    await db.query("INSERT INTO worker_state(key,value,updated_at) VALUES ($1,'{}',$2)",[r.marker,r.decidedAt]);
    await db.query('INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES ($1,$2,$3,$4,$5)',
      [r.marker,r.market,r.day,event,r.decidedAt]);
    await db.query(`INSERT INTO candidates(id,market,symbol,exchange,name,side,quantity,price,reason,evidence,origin,source,trading_date,created_at)
      VALUES ('AAPL','US','AAPL','NASD','애플','sell',2,202,'보유 비중 축소','["demo:daily"]','strategy','preopen','2026-11-02','2026-11-02 14:12Z');
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,trading_date,created_at,updated_at,
        status,cost_basis,filled_amount,filled,broker_id)
      VALUES ('O','AAPL','US','AAPL','NASD','sell',2,202,'2026-11-02','2026-11-02 14:31Z','2026-11-02 14:33Z',
        'filled',215,404,2,'broker-private');
      UPDATE ax_job_schedule SET checked_through='2026-11-02T21:29:00Z';`);
    const at=(min:number)=>new Date(Date.parse('2026-11-02T21:30:00Z')+min*60_000);
    const publish=async(min:number)=>{
      const asOf=at(min).toISOString();
      const input={...seed,...await loadEvaluationData(db,asOf),asOf};
      await publishEvaluation(join(root,'evaluations','fixture'),input,scoreOutcomes(input,linkOutcomes(input)));
    };
    const check=async(min:number)=>{
      await tickQualityJobs(at(min));
      const job=(await jobState()).jobs[0];
      assert.doesNotMatch(JSON.stringify(job),/broker-private/);
      return job;
    };
    await publish(0);
    const first=await check(0);
    assert.equal(first.status,'published');
    assert.match(first.result.lines.join(' '),/평가 [0-9a-f]{10}/);
    await db.query("UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs,0,reason}',to_jsonb('교체'::text))");
    await updateJob({action:'recheck',id:first.id});
    const edited=await check(1);
    assert.equal(edited.status,'waiting_data');
    assert.match(edited.result.lines.join(' '),/평가본 확인 대기/);
    await db.query('UPDATE evaluation_runs SET event=$1',[event]);
    await db.query("UPDATE orders SET filled=1,filled_amount=202,status='partial',updated_at='2026-11-02 14:33Z'");
    const corrected=await check(16);
    assert.equal(corrected.status,'waiting_data');
    assert.match(corrected.result.lines.join(' '),/1\/2주 체결/);
    await publish(17);
    const verified=await check(31);
    assert.equal(verified.status,'published');
    assert.match(verified.result.lines.join(' '),/평가 [0-9a-f]{10}/);
    assert.equal((await db.query('SELECT count(*) n FROM orders')).rows[0].n,'1');
  });
});
