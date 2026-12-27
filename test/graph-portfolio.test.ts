import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Target} from '../src/graph-target.ts';
import {graphPortfolio} from '../src/graph-portfolio.ts';

const base:Target={market:'US',day:'2026-11-02',at:new Date('2026-11-02T14:42Z'),
  question:'',purpose:'portfolio',anchor:null,symbols:[]};

test('G23 · 같은 스냅숏의 현금·환율·보유액, 순자산과 원화 평가 합계 분리',async()=>{
  const row={id:'11',at:base.at,nav:null,cash_krw:80000,fx:1000,
    account_details:{cash:{KRW:80000,USD:0},overseasSecuritiesKrw:20000},
    holdings:[{market:'US',symbol:'NVDA',quantity:2,marketValue:20,valueKrw:20000}]};
  const read=(fx:number|null)=>graphPortfolio({query:async()=>({rows:[{...row,fx}]})} as any,base);
  const rows=await read(1000);
  const val=(field:string)=>rows.find(r=>r.field===field)?.value;
  assert.equal(val('cashUsd'),0);
  assert.equal(val('cashKrw'),80000);
  assert.equal(val('assets'),100000);
  assert.equal(val('nav'),'미확인');
  assert.equal(val('USWeight'),20);
  assert.equal(val('weight'),20);
  assert(rows.length<=12&&rows.every(f=>f.root==='valuation:11'&&f.path.length===3));
  const missing=await read(null);
  assert(!missing.some(r=>r.field==='assets'||r.field==='USWeight'));
  assert(missing.some(r=>r.group==='limit'&&String(r.value).includes('환율 미확인')));
});

test('포트폴리오·장전 확정 지수·누적 주문은 요청 시각과 종목을 벗어나지 않는다',{skip},()=>inDatabase(async db=>{
  await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings) VALUES
    ('2026-11-02T14:41Z',100,90,1000,'[]'),('2026-11-02T14:43Z',300,280,1100,'[]');
    INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
    VALUES ('US','index','NASDAQ','2026-10-30',1,'2026-10-30T20:00Z','2026-11-02T14:27Z',201,'kis.indexDaily','index'),
    ('US','index','NASDAQ','2026-10-30',2,'2026-10-30T20:00Z','2026-11-02T14:38Z',202,'kis.indexDaily','index');
    INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,trading_date,created_at,updated_at)
    VALUES ('O','US','AAPL','NASD','buy',5,10,'open','2026-11-02','2026-11-02T14:30Z','2026-11-02T14:30Z'),
    ('O2','US','NVDA','NASD','buy',1,10,'open','2026-11-02','2026-11-02T14:30Z','2026-11-02T14:30Z');
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled)
    VALUES ('app','O','2026-11-02T14:40Z','partial',2),('app','O','2026-11-02T14:40Z','partial',3),
      ('broker','O','2026-11-02T14:41Z','filled',5),('app','O','2026-11-02T14:43Z','filled',5)`);
  assert.equal((await graphPortfolio(db,base)).find(f=>f.field==='nav')?.value,100);
  const indices=await graphPortfolio(db,{...base,purpose:'market_brief'});
  assert.equal(indices.find(f=>f.field==='close')?.value,201);
  assert.equal(indices.filter(f=>f.group==='limit').length,2);
  assert.equal((await graphPortfolio(db,{...base,purpose:'graph_read',question:'지수'})).find(f=>f.field==='close')?.value,202);
  const trades=await graphPortfolio(db,{...base,purpose:'trade_review',symbols:['AAPL']});
  assert.equal(trades.length,1);
  assert.equal(trades[0].value,3);
  assert.match(trades[0].path[2],/^observation:/);
}));
