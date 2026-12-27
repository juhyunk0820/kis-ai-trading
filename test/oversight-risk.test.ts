import {skip,inDatabase} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {strict as assert} from 'node:assert';
import test from 'node:test';
import {replayHash} from '../src/model.ts';
import {syncIdentities} from '../src/ontology-identity.ts';
import {riskReview,unresolvedOrders} from '../src/oversight-risk.ts';
import {checkMandate,readMandate} from '../src/mandate.ts';

const now=new Date('2026-12-10T14:59Z');
test('risk review rejects an invalid cutoff before accessing account data',async()=>{
  await assert.rejects(()=>riskReview({query:()=>assert.fail()},new Date(NaN)),/시각/);
});

test('read-only risk review uses as-of observations, scoped holdings and verified shared buying power',{skip},()=>inDatabase(async db=>{
  async function read(){
    const c=await db.connect();
    try{
      await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result=await riskReview(c,now);
      assert.deepEqual(await unresolvedOrders(c,now),result.unresolved);
      return {result,metric:(label:string)=>result.metrics.find(m=>m.label===label)!};
    }finally{await c.query('ROLLBACK');c.release();}
  }
  const empty=await read();
  assert.equal(empty.metric('동일 발행사 최대 비중').state,'pending');
  assert.equal(empty.metric('미국 장전 공동 구매 예산').state,'pending');
  assert.equal(empty.metric('위임 한도').state,'pending');
  await seedShadow(db,'US','2026-12-10');
  await db.query(`UPDATE trading_mandate SET updated_at='2026-12-09T01:00Z',
    max_weight_pct=20,daily_loss_pct=5,us_daily_buy_max=400,us_order_max=600;
    INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','AMD','NASD','AMD');
    INSERT INTO valuations(as_of,nav,cash_krw,fx,account_details,holdings) VALUES
      ('2026-12-09T12:00Z',1100000,1100000,1000,'{}','[]'),
      ('2026-12-10T14:40Z',1000000,500000,1000,'{"cash":{"KRW":500000,"USD":0}}',
      '[{"market":"US","symbol":"NVDA","quantity":3,"marketValue":300,"valueKrw":300000},
        {"market":"US","symbol":"AMD","quantity":2,"marketValue":200,"valueKrw":200000}]'),
      ('2026-12-10T15:00Z',1200000,1200000,900,'{}','[]');
    INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_time,source_day) VALUES
      ('US','NVDA','NVDA',100,'USD','체결 구독','2026-12-10T14:58Z','2026-12-10T14:38Z','2026-12-10');
    INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,created_at)
      VALUES('C','US','NVDA','NVDA','NASD','2026-12-10','buy',5,100,'fixture','2026-12-10T14:15Z');
    INSERT INTO orders(id,candidate_id,market,symbol,exchange,trading_date,side,quantity,price,status,created_at,updated_at,filled,broker_id)
      VALUES ('O','C','US','NVDA','NASD','2026-12-10','buy',5,100,'partial','2026-12-10T14:30Z','2026-12-10T14:35Z',2,'hidden'),
        ('Old',null,'US','AMD','NASD','2026-12-08','sell',1,100,'unknown','2026-12-08T15:00Z','2026-12-08T16:00Z',0,null),
        ('Next',null,'US','AMD','NASD','2026-12-10','sell',1,100,'open','2026-12-10T15:00Z','2026-12-10T15:00Z',0,null);
    INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES
      ('1','O','2026-12-10T14:36Z','hidden','hidden'),('2','O','2026-12-10T15:00Z','hidden','hidden');
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,limit_price) VALUES
      ('app','O','2026-12-10T14:35Z','partial',3,100),('broker','O','2026-12-10T14:44Z','filled',5,100),
      ('app','O','2026-12-10T15:00Z','filled',5,100);`);
  await syncIdentities(db);
  await db.query(`INSERT INTO ontology_issuers(provider,external_id) VALUES('SEC','0000000011');
    UPDATE ontology_codes SET issuer_id=(SELECT id FROM ontology_issuers LIMIT 1),
      sector_scheme='SIC',sector_code='001',valid_from='2026-12-01',known_from='2026-12-01'
      WHERE symbol IN ('AMD','NVDA') AND known_to IS NULL`);
  const {result,metric}=await read();
  assert.deepEqual(result.unresolved.map(o=>[o.id,o.day,o.status]),[['Old','2026-12-08','unknown'],['O','2026-12-10','partial']]);
  assert.match(result.unresolved[0].note,/장 종료 후/);
  assert.match(result.unresolved[1].note,/3\/5주.+23:35.+23:36/);
  assert.doesNotMatch(JSON.stringify(result),/hidden/);
  assert.equal(metric('주문 대사').state,'warning');
  assert.match(metric('주문 대사').note,/US AMD.+동일 종목/);
  assert.equal(metric('미국 자율 매수 한도').value,'500 USD');
  assert.equal(metric('미국 자율 매수 한도').state,'warning');
  assert.equal(metric('동일 발행사 최대 비중').value,'50%');
  assert.equal(metric('동일 산업 최대 비중').value,'50%');
  assert.equal(metric('종목별 평가 비중').state,'warning');
  assert.equal(metric('하루 손실 한도').state,'warning');
  assert.equal(metric('장중 시세 지연·미확인').value,'5 / 5개');
  assert.match(metric('장중 시세 지연·미확인').note,/주문 직전 종목별 시세/);
  assert.equal(metric('미국 장전 공동 구매 예산').value,'300 / 800 USD');
  await db.query(`UPDATE trading_mandate SET max_weight_pct=10;
    INSERT INTO valuations(as_of,nav,fx,holdings) VALUES
      ('2026-12-10T14:29Z',5000000,1000,'[{"market":"US","symbol":"NVDA","quantity":1,"valueKrw":100000}]');
    UPDATE valuations SET nav=5000000,cash_krw=4600000,account_details='{"cash":{"KRW":4600000,"USD":0}}',
      holdings='[{"market":"US","symbol":"NVDA","quantity":4,"marketValue":400,"valueKrw":400000}]'
      WHERE as_of='2026-12-10T14:40Z'`);
  const partial=await read();
  assert.equal(partial.metric('종목별 평가 비중').value,'8%');
  assert.equal(partial.metric('미체결 반영 종목 비중').value,'12%');
  assert.equal(partial.metric('미체결 반영 종목 비중').state,'warning');
  await db.query(`INSERT INTO orders(id,market,symbol,exchange,trading_date,side,quantity,price,status,created_at,updated_at,filled)
    VALUES ('Directed','US','NVDA','NASD','2026-12-10','buy',1,100,'filled','2026-12-10T14:50Z','2026-12-10T14:51Z',1)`);
  const recent=await read();
  assert.equal(recent.metric('미체결 반영 종목 비중').value,'14%');
  assert.equal(recent.metric('미국 자율 매수 한도').value,'500 USD');

  // Both picks fit each symbol's isolated limit. The KRW conversion funds just one basket.
  const {event}=(await db.query('SELECT event FROM evaluation_runs')).rows[0];
  const {request}=(await db.query('SELECT request FROM ai_payloads')).rows[0];
  const next={ref:'S2',symbol:'AMD',company:'AMD'};
  request.input.inputs.push({...request.input.inputs[0],...next});
  event.inputs.push({...event.inputs[0],...next,name:'AMD',rank:2,effectiveQuantity:6,quantity:6});
  event.call.inputHash=replayHash(request.input);
  await db.query('UPDATE evaluation_runs SET event=$1',[event]);
  await db.query('UPDATE ai_payloads SET request=$1',[request]);
  await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
    SELECT market,kind,'AMD',day,revision,session_close,observed_at,close,source,adjustment FROM price_revisions WHERE symbol='NVDA';
    UPDATE ontology_codes SET known_from='2026-12-11' WHERE symbol='AMD';
    UPDATE orders SET updated_at='2026-12-10T14:58Z',status='cancelled' WHERE id='Old';
    UPDATE orders SET updated_at='2026-12-10T14:58Z',status='filled',filled=5 WHERE id='O'`);
  const changed=await read();
  assert.deepEqual(changed.result.unresolved,[]);
  assert.equal(changed.metric('미체결 반영 종목 비중').value,'14%');
  assert.equal(changed.metric('미체결 반영 종목 비중').state,'warning');
  const intent={market:'US',symbol:'NVDA',side:'buy',quantity:1,price:100,tradingDate:'2026-12-10'} as const;
  const limits={...await readMandate(db),dailyBuyMax:{KR:null,US:null},maxWeightPct:14};
  const hold=await checkMandate(db,intent,limits,now);
  assert.equal(hold?.code,'weight');
  assert.match(hold!.reason,/16\.0%/);
  assert.equal(await checkMandate(db,intent,{...limits,maxWeightPct:16},now),null);
  await db.query("UPDATE ontology_codes SET known_from='2026-12-11' WHERE symbol='NVDA'");
  const missing=await read();
  assert.equal(missing.metric('동일 발행사 최대 비중').state,'pending');
  assert.match(missing.metric('동일 산업 최대 비중').note,/누락 1\/1/);
  assert.equal(changed.metric('미국 장전 공동 구매 예산').value,'900 / 800 USD');
  assert.equal(changed.metric('미국 장전 공동 구매 예산').state,'warning');
  event.inputs[1].blocked='budget';
  event.inputs[1].effectiveQuantity=0;
  await db.query('UPDATE evaluation_runs SET event=$1',[event]);
  const prevented=(await read()).metric('미국 장전 공동 구매 예산');
  assert.equal(prevented.value,'300 / 800 USD');
  assert.match(prevented.note,/사전 차단 1건/);
  await db.query('UPDATE research SET model_allowed=false');
  assert.equal((await read()).metric('미국 장전 공동 구매 예산').state,'pending');
}));
