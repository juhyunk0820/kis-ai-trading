import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadEvaluationData } from '../src/evaluation-data.ts';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';
import { linkOutcomes } from '../src/evaluation.ts';

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('평가 원장: 과거 시점, 주문 대사, 오너 개입, 동명 지수와 가격 정정, 도입 전 자료를 구별한다',
  {skip:!connection}, async () => {
  const schema = 'test_evaluation_' + randomUUID().replaceAll('-','');
  const admin = new pg.Client({connectionString:connection});
  await admin.connect();
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(connection!);
  url.searchParams.set('options','-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APP_MODE = 'paper';
  const {db,initDb} = await import('../src/db.ts');
  try {
    assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema);
    await initDb();
    const read = async (asOf:string) => {
      const c = await db.connect();
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return await loadEvaluationData(c,asOf);
      } finally { await c.query('ROLLBACK'); c.release(); }
    };
    await db.query(`
      INSERT INTO worker_state(key,value,updated_at) VALUES
        ('plan-US-2026-11-02','{"proposedBuys":0,"proposedSells":1,"holdReasons":{"buy":"시장 보류","sell":"무시"}}','2026-11-02 14:15Z'),
        ('plan-KR-2026-11-02','{"picks":0,"model":"not-the-routed-model","holdReasons":{"buy":"근거 없음"}}','2026-11-01 23:55Z'),
        ('plan-US-2026-01-01','{}','2026-01-01 12:00Z'),
        ('plan-US-2026-11-03','{}','2026-11-03 14:15Z');
      INSERT INTO candidates(id,market,symbol,exchange,name,side,quantity,price,reason,origin,source,trading_date,created_at)
        SELECT id,'US',sym,'NASD',sym,'sell',5,100,'근거',origin,source,'2026-11-02','2026-11-02 14:15Z'
        FROM (VALUES
          ('D1','SP500','strategy','preopen'),('D2','AAPL','strategy','preopen'),
          ('D3','TSLA','strategy','preopen'),('D4','AMD','strategy','preopen'),
          ('D5','NVDA','strategy','adopted'),('D6','MSFT','owner_chat',NULL),('D7','META','signal',NULL)
        ) AS v(id,sym,origin,source);
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,trading_date,created_at,updated_at,status,cost_basis)
        SELECT 'private-'||id,id,market,symbol,exchange,side,quantity,price,trading_date,
          '2026-11-02 14:31Z','2026-11-02 14:31Z','sending',90 FROM candidates WHERE id NOT IN ('D3','D4');
      UPDATE orders SET status='open',broker_id='broker-'||candidate_id,updated_at='2026-11-02 14:32Z' WHERE candidate_id IN ('D1','D2');
      UPDATE orders SET status='partial',filled=1,filled_amount=100,updated_at='2026-11-02 14:35Z' WHERE candidate_id='D1';
      UPDATE orders SET filled=2,filled_amount=201,updated_at='2026-11-02 14:35Z' WHERE candidate_id='D1';
      UPDATE orders SET status='filled',filled=5,filled_amount=503,updated_at='2026-11-03 00:00Z' WHERE candidate_id='D1';
      UPDATE orders SET owner_approved_at='2026-11-02 14:20Z' WHERE candidate_id='D2';
      INSERT INTO order_proposals(candidate_id,code,reason,status,created_at,decided_at)
        VALUES ('D3','order','확인','accepted','2026-11-02 14:31Z','2026-11-03 00:00Z');
      INSERT INTO external_order_observations(id,market,trading_date,broker_id,symbol,side,quantity,filled,status,classification,first_seen,last_seen)
        SELECT 'private-ext-'||id,'US','2026-11-02','broker-'||id,'SP500','sell',5,0,'open',kind,'2026-11-02 14:33Z','2026-11-02 14:33Z'
        FROM (VALUES ('D1','external'),('manual','external'),('unclear','unresolved')) AS v(id,kind);
      INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
        SELECT 'US',kind,'SP500','2026-11-02',rev,'2026-11-02 21:00Z',seen::timestamptz,100,price,'fixture',adj
        FROM (VALUES ('index','index',1,'2026-11-02 21:01Z',5000), ('stock','adjusted',1,'2026-11-02 21:01Z',101),
          ('stock','adjusted',2,'2026-11-02 21:01Z',102),('stock','adjusted',3,'2026-11-03 00:00Z',103)
        ) AS v(kind,adj,rev,seen,price);
    `);
    const early = await read('2026-11-02T14:31:30Z');
    assert.equal(early.orders.find(o => o.candidateId === 'D1')?.receipt,false);
    assert.equal(early.prices.length,0);
    const t = '2026-11-02T22:00:00Z';
    const point = await read(t);
    assert.equal(point.runs.length,2);
    assert.equal(point.runs[0].call,null);
    assert.equal(point.runs[0].holdReasons.buy,'');
    const legacy = point.runs[1];
    assert.equal(legacy.legacy,true);
    assert.equal(legacy.decidedAt,null);
    assert.deepEqual(legacy.holdReasons,{buy:'시장 보류',sell:''});
    assert.equal(legacy.inputs.length,4);
    assert.equal(legacy.inputs[0].quantity,null);
    assert.equal(legacy.inputs[0].effectiveQuantity,5);
    assert.deepEqual(point.other,{owner:1,rule:2,external:1});
    assert.deepEqual(point.orders.map(o => [o.candidateId,o.status,o.directed,o.receipt,o.filled,o.amount]),[
      ['D1','partial',false,true,2,201],['D2','open',true,true,0,null],['D3','pending',false,false,0,null],
    ]);
    assert.equal(point.orders[0].basis,90);
    assert.deepEqual(point.prices.map(p => [p.kind,p.revision,p.close]),[['index',1,5000],['stock',2,102]]);
    assert.doesNotMatch(JSON.stringify(point),/private-|broker-|not-the-routed-model/);
    const later = await read('2026-11-03T00:01:00Z');
    assert.equal(later.orders[0].filled,5);
    assert.equal(later.orders[2].directed,true);
    assert.equal(later.prices[1].close,103);

    const event = {...legacy,legacy:false,decidedAt:'2026-11-02T14:15:00Z',strategyVersion:4,inputs:[
      {...legacy.inputs[0],ref:'S1',quantity:10,gate:'reduced'},
      {...legacy.inputs[1],ref:'S2',candidateId:null,kind:'hold',reason:'명시적 보류'},
      {...legacy.inputs[2],ref:'S3',candidateId:null,kind:'unselected',reason:null},
    ]};
    await db.query(`INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at)
      VALUES ($1,'US','2026-11-02',$2,'2026-11-02 14:16Z')`,[event.marker,JSON.stringify(event)]);
    const captured = await read(t);
    assert.equal(captured.runs[1].legacy,false);
    assert.deepEqual(captured.runs[1].inputs.map(i => i.kind),['sell','hold','unselected']);
    assert.deepEqual(captured.orders.map(o => o.candidateId),['D1']);
    assert.match(captured.orders[0].observationRef!,/^observation:\d+$/);
    const queryAgain=async()=> (await read(t)).runs[1].inputs[0].executionIssue;
    await db.query("UPDATE orders SET exchange='NYSE' WHERE candidate_id='D1'");
    assert.match((await queryAgain())!,/주문/);
    assert.equal((await read(t)).orders.length,0);
    await db.query("UPDATE orders SET exchange='NASD' WHERE candidate_id='D1'");
    await db.query("UPDATE candidates SET origin='owner_chat' WHERE id='D1'");
    assert.match((await queryAgain())!,/후보/);
    await db.query("UPDATE candidates SET origin='strategy' WHERE id='D1'");
    await db.query("UPDATE candidates SET reason='기록 정정' WHERE id='D1'");
    assert.match((await queryAgain())!,/후보/);
    await db.query("UPDATE candidates SET reason='근거' WHERE id='D1'");
    // A stopped buy is intentionally kept at the proposed size in candidates,
    // while the captured effective quantity is zero. Ordinary risk blocks have no candidate.
    const stopped={...event,holdReasons:{buy:'',sell:''},inputs:[
      {...event.inputs[0],symbol:'TEST1',ref:'S1',side:'buy',kind:'buy',gate:'stopped',candidateId:'S',
        quantity:7,effectiveQuantity:0},
      {...event.inputs[0],symbol:'TEST2',ref:'S2',side:'buy',kind:'buy',gate:null,blocked:'risk',candidateId:null,
        quantity:4,effectiveQuantity:0},
      {...event.inputs[0],symbol:'TEST3',ref:'S3',side:'buy',kind:'buy',gate:null,candidateId:'H',
        quantity:2,effectiveQuantity:2},
    ]};
    await db.query("UPDATE evaluation_runs SET event=$1",[stopped]);
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,reason,quantity,price,ai_gate,source,created_at)
      VALUES ('S','US','TEST1','시험','NASD','2026-11-02','buy','근거',7,100,'stopped','preopen','2026-11-02 14:15Z'),
        ('H','US','TEST3','시험','NASD','2026-11-02','buy','근거',2,100,NULL,'preopen','2026-11-02 14:15Z');
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,trading_date,created_at,updated_at,status)
        VALUES('halt','H','US','TEST3','NASD','buy',2,100,'2026-11-02','2026-11-02 14:31Z','2026-11-02 14:31Z','sending');
      UPDATE orders SET status='not_sent',updated_at='2026-11-02 14:32Z' WHERE id='halt';`);
    const linked=async()=>linkOutcomes({...syntheticEvaluation(),...await read(t),asOf:t});
    const decisions=await linked();
    assert.deepEqual(decisions.map(d=>[d.symbol,d.blocked,d.allowed,d.executionState,d.order?.status]),[
      ['TEST1','stopped',0,'no_order',undefined],['TEST2','risk',0,'no_order',undefined],
      ['TEST3',null,2,'no_order','not_sent'],
    ]);
    await db.query("DELETE FROM orders WHERE id='halt'; DELETE FROM report_order_states WHERE order_id='halt'; DELETE FROM candidates WHERE id IN ('S','H')");
    await db.query(`ALTER TABLE evaluation_runs RENAME TO saved_runs;
      ALTER TABLE price_revisions RENAME TO saved_prices;`);
    const older = await read(t);
    assert.deepEqual(older,{...point,prices:[]});
  } finally {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  }
});
