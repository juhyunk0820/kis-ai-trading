import assert from 'node:assert/strict';
import test from 'node:test';
import { inDatabase, skip } from './support/ontology.ts';
import { buildPeriods, type Balance, type IndexClose, type Order } from '../src/period-performance-data.ts';
import { applyReview, type Review } from '../src/nav-review.ts';
import type { PortfolioInput } from '../src/evaluation-portfolio.ts';
import { periodPerformance } from '../src/period-performance.ts';
import { reconcileEvidence } from '../src/performance-evidence.ts';
import { kisOrderKey,kisBranchKey,kisSetKey } from '../src/kis/accounting.ts';

const kr=(quantity=2,marketValue=2_000)=>({market:'KR' as const,symbol:'005930',currency:'KRW',
  exchange:'KRX',name:'삼성전자',averagePrice:900,quantity,marketValue,valueKrw:marketValue});
const us=(fx:number,value=50)=>({market:'US' as const,symbol:'ABC',exchange:'NASD',
  currency:'USD',quantity:1,marketValue:value,averagePrice:49,valueKrw:value*fx});
const day=(n:number)=>'2026-12-'+String(n).padStart(2,'0');
const time=(n:number)=>day(n)+'T14:59:00.000000Z';
function balance(n:number,holdings:Balance['holdings']=[kr()],fx=1300):Balance{
  return {day:day(n),at:time(n),nav:null,fx,cash_krw:1000,holdings,account_details:{
    mode:'paper',balanceStartedAt:day(n)+'T14:58:59Z',cash:{KRW:1000,USD:0},exchangeRateUsdKrw:fx,
    overseasSecuritiesKrw:holdings.filter(h=>h.market==='US').reduce((s,h)=>s+h.valueKrw!,0)}};
}
const order:Order={market:'KR',symbol:'005930',day:day(8),side:'buy',qty:1,filled:1,amount:1050,
  status:'filled',external:false,receipt:true,created:new Date(day(8)+'T00:01Z'),observed:new Date(day(8)+'T00:02Z')};
function run(balances:Balance[],orders:Order[]=[],reviews:PortfolioInput=[],indices:IndexClose[]=[]){
  return buildPeriods({balances,orders,reviews,indices,asOf:new Date('2026-12-10T14:59:59Z')});
}
function review(n:number,navKrw:number,extras:Partial<Review>={}){
  return applyReview({day:day(n),valuationAt:time(n),navKrw:null,externalKrw:null,flowAtEnd:null,usdExposure:false,fx:null,
    fxSource:null,costsIncluded:null,riskFreeDaily:null},
    {revision:1,reviewedAt:'2026-12-10T00:00Z',navKrw,usdExposure:false,fx:null,depositKrw:0,
      withdrawalKrw:0,timing:'none',feesKrw:0,taxKrw:0,outstandingKrw:0,...extras});
}
test('paper assets are observable even without net NAV. No zero transfer assumption, no fabricated returns',()=>{
  const {days,symbols}=run([balance(7),balance(8,[kr(2,2100)])]);
  assert.equal(symbols[0].id,'KR:005930');
  assert.equal(days[1].account.basis,'assets');
  assert.equal(days[1].account.assetsKrw,3100);
  assert.equal(days[1].account.cashKrw,1000);
  assert.equal(days[1].account.returnPct,null);
  assert.equal(days[1].account.externalKrw,null);
  assert.ok(days[1].account.reason);
  assert.equal(days[1].positions[0].pnlKrw,100);
  assert.equal(days[1].positions[0].returnPct,5);
  assert.equal(days[1].positions[0].grossBuysKrw,0);
});
test('reviewed daily net P&L separates broker value and assets, deducts outstanding cost once, excludes transfers',()=>{
  const rows=run([7,8,9].map(n=>balance(n)),[],[
    review(7,3000),review(8,3360,{feesKrw:8,taxKrw:2,outstandingKrw:10,depositKrw:200,timing:'end'}),
    review(9,3300,{withdrawalKrw:50,timing:'end'}),
  ]).days;
  assert.equal(rows[1].account.valueKrw,3350);
  assert.equal(rows[1].account.assetsKrw,3000);
  assert.equal(rows[1].account.basis,'review');
  assert.equal(rows[1].account.externalKrw,200);
  assert.equal(rows[1].account.pnlKrw,150);
  assert.ok(Math.abs(rows[1].account.returnPct!-5)<1e-10);
  assert.equal(rows[2].account.pnlKrw,0);
  assert.equal(rows[2].account.returnPct,0);
});
test('known intraday cash blocks only rate, superseded valuations block all results',()=>{
  const {days}=run([7,8,9,10].map(n=>balance(n)),[],[
    review(7,3000),review(8,3100,{timing:'intraday',depositKrw:100}),review(9,3200),review(10,3300)]);
  assert.equal(days[1].account.pnlKrw,0);
  assert.equal(days[1].account.returnPct,null);
  assert.equal(days[2].account.pnlKrw,100);
  assert.equal(days[3].partial,true);
  assert.equal(days[3].account.returnPct,null);
  const stale=run([balance(7),balance(8)],[],[review(7,3000),{...review(8,3100),valuationAt:time(7)}]);
  assert.equal(stale.days[1].account.basis,'assets');
  assert.equal(stale.days[1].account.pnlKrw,null);
});
test('missing KST days stay visible and invalidate the next interval, never shorten to a convenient start',()=>{
  const {days}=run([balance(7),balance(9),balance(10,[kr(2,1900)])]);
  assert.deepEqual(days.map(x=>x.day),[7,8,9,10].map(day));
  assert.equal(days[1].at,null);
  assert.equal(days[2].positions[0].returnPct,null);
  assert.equal(days[3].positions[0].returnPct,-5);
});
test('US holding valuations use their own broker FX, including valid decimal conversion and zero USD cash',()=>{
  const rows=run([balance(7,[us(1300.12)],1300.12),balance(8,[us(1312.56,51.25)],1312.56)]).days;
  assert.equal(rows[1].account.assetsKrw,68268.7);
  assert.equal(rows[1].positions[0].valueKrw,67268.7);
  assert.equal(rows[1].positions[0].pnlKrw,2262.7);
  assert.ok(Math.abs(rows[1].positions[0].returnPct!-(2262.7/65006*100))<1e-10);
});
test('partial currency groups, missing FX or inconsistent equivalent cannot be added as whole-account totals',()=>{
  for(const fault of ['unknown-cash','missing-fx','wrong-fx','wrong-value','no-item']){
    const v=balance(8,[kr(),us(1300)]);
    if(fault==='unknown-cash')v.account_details!.cash!.USD=null;
    if(fault==='missing-fx')v.fx=null;
    if(fault==='wrong-fx')v.account_details!.exchangeRateUsdKrw=1299;
    if(fault==='wrong-value')v.holdings[1].valueKrw=62000;
    if(fault==='no-item')v.holdings.pop();
    const row=run([balance(7,[kr(),us(1300)]),v]).days[1];
    assert.equal(row.account.assetsKrw,null,fault);
    if(fault!=='unknown-cash')assert.equal(row.positions[1].pnlKrw,null,fault);
  }
});
test('whole KRX session reconciles final purchases, partial fills cancelled, and a full close',()=>{
  const rows=run([balance(7,[]),balance(8,[kr(1,1100)]),balance(9,[])],[
    {...order,qty:3,status:'cancelled'},
    {...order,day:day(9),amount:1200,side:'sell',created:new Date(day(9)+'T00:30Z'),observed:new Date(day(9)+'T01:00Z')},
  ]).days;
  const buy=rows[1].positions[0],sell=rows[2].positions[0];
  assert.equal(buy.grossBuysKrw,1050);
  assert.equal(buy.pnlKrw,50);
  assert.equal(buy.returnPct,50/1050*100);
  assert.equal(sell.grossSalesKrw,1200);
  assert.equal(sell.quantity,0);
  assert.equal(sell.pnlKrw,100);
  assert.equal(sell.returnPct,100/1100*100);
});
test('a confirmed same-day KR round trip is not lost when both daily holdings are flat',()=>{
  const sell={...order,side:'sell',amount:1170,exchange:'KOSPI',observed:new Date(day(8)+'T05:00Z')};
  const flat=[balance(7,[]),balance(8,[])];
  const result=run(flat,[{...order,exchange:'KRX'},sell]);
  assert.equal(result.symbols[0].id,'KR:005930');
  assert.equal(result.days[1].positions[0].quantity,0);
  assert.equal(result.days[1].positions[0].pnlKrw,120);
  assert.equal(result.days[1].positions[0].returnPct,120/1050*100);
  const conflict=run(flat,[{...order,exchange:'KOSDAQ'},sell]);
  assert.equal(conflict.days[1].positions[0].pnlKrw,null);
});
test('legacy fill with exact one-way quantity change remains unpriced, without blocking an already settled following day',()=>{
  const legacy=balance(8,[kr(3,3300)]);
  delete legacy.account_details!.balanceStartedAt;
  const rows=run([balance(7),legacy,balance(9,[kr(3,3366)])],[{...order,receipt:null}]).days;
  assert.equal(rows[1].positions[0].pnlKrw,null);
  assert.match(rows[1].positions[0].reason!,/시작 시각과 당시 접수/);
  assert.equal(rows[2].positions[0].grossBuysKrw,0);
  assert.equal(rows[2].positions[0].pnlKrw,66);
  assert.equal(rows[2].positions[0].returnPct,2);
  const sold=balance(8,[]);
  delete sold.account_details!.balanceStartedAt;
  const flat=run([balance(7,[kr(1)]),sold,balance(9,[])],[{...order,side:'sell',receipt:null}]).days;
  assert.equal(flat[1].positions[0].returnPct,null);
  assert.deepEqual(flat[2].positions,[]);
  const withStart=run([balance(7),balance(8,[kr(3,3300)])],[{...order,receipt:null}]);
  assert.equal(withStart.days[1].positions[0].returnPct,null);
  assert.match(withStart.days[1].positions[0].reason!,/당시 증권사 접수/);
});
test('ambiguous legacy orders cannot release the next interval based on an apparent quantity match',()=>{
  const legacy=balance(8,[kr(3,3300)]);
  delete legacy.account_details!.balanceStartedAt;
  for(const activity of [
    [{...order,receipt:false}],[{...order,receipt:null,external:true}],[{...order,receipt:null,amount:null}],
    [{...order,receipt:null,qty:2,filled:2}],[{...order,receipt:null,qty:2,status:'cancelled'}],
    [{...order,receipt:null,observed:new Date(day(9)+'T01:00Z')}],
    [{...order,receipt:null,qty:2,filled:2},{...order,receipt:null,side:'sell'}]
  ]){
    const rows=run([balance(7),legacy,balance(9,[kr(3,3366)])],activity).days;
    assert.equal(rows[1].positions[0].returnPct,null);
    assert.equal(rows[2].positions[0].returnPct,null);
  }
});
test('the complete history is retained beyond a year and KST midnight turns the partial flag off',()=>{
  const early={...balance(7),day:'2025-12-01',at:'2025-12-01T11:00Z'};
  const late=balance(10);
  const data=buildPeriods({asOf:new Date('2026-12-10T15:00Z'),balances:[early,late],reviews:[],orders:[],indices:[]});
  assert.equal(data.days.length,375);
  assert.equal(data.days.at(-1)!.partial,false);
  assert.equal(data.days.at(-1)!.positions[0].pnlKrw,null);
});
test('no admission from late, incomplete, ambiguous, foreign or contradictory trade evidence',()=>{
  for(const change of [{receipt:false},{external:true},{amount:null},{status:'unknown'},{status:'partial'},
    {observed:new Date(day(8)+'T14:59Z')},{created:new Date(day(8)+'T00:05Z')},{qty:2},{side:'sell'}]){
    const {days}=run([balance(7),balance(8,[kr(3,3300)])],[{...order,...change}]);
    assert.equal(days[1].positions[0].returnPct,null);
    assert.ok(days[1].positions[0].reason);
  }
  const v=balance(8,[kr(3,3300)]);
  v.account_details!.balanceStartedAt=day(8)+'T03:00Z';
  assert.equal(run([balance(7),v],[order]).days[1].positions[0].pnlKrw,null);
  const american={...order,market:'US' as const,symbol:'ABC',day:day(7)};
  const usRows=run([balance(7,[us(1300)]),balance(8,[us(1300)])],[american]).days;
  assert.equal(usRows[1].positions[0].returnPct,null);
});
test('conflicting exchange, duplicate holdings, unexplained disappearance and average-price change all withhold symbol returns',()=>{
  for(const holdings of [[{...kr(),exchange:'KOSDAQ'}],[kr(),kr()],[],[{...kr(),averagePrice:1050}],[kr(4,4000)]]){
    const {days}=run([balance(7),balance(8,holdings)]);
    assert.equal(days[1].positions[0].returnPct,null);
    assert.ok(days[1].positions[0].reason);
    if(holdings.length>1)assert.equal(days[1].account.assetsKrw,null);
  }
});
test('index is the exact latest session closed by the observation, no stale or next-day substitution',()=>{
  const daily=run([balance(8),balance(9)],[],[],[
    {symbol:'KOSPI',day:day(8),sessionClose:new Date(day(8)+'T06:30Z'),close:3100},
    {symbol:'SP500',day:day(7),sessionClose:new Date(day(7)+'T21:00Z'),close:6900},
    {symbol:'SP500',day:day(8),sessionClose:new Date(day(8)+'T20:59Z'),close:7000}
  ]).days;
  assert.deepEqual(daily[0].indices,{KOSPI:3100,SP500:6900});
  assert.deepEqual(daily[1].indices,{KOSPI:null,SP500:null});
});
test('historical KR order evidence upgrades an exact one-way day without changing receipt history',()=>{
  const end=balance(8,[kr(3,3300)]);
  delete end.account_details!.balanceStartedAt;
  const scope='test',source={...order,broker_id:'000935',branch:'06',receipt:null};
  const key=kisOrderKey(scope,'KR',source.day,source.broker_id);
  function check(fault={},complete=true){
    const shared={market:'KR' as const,day:source.day,valuation_at:null,observed_at:new Date(day(9))};
    const result=reconcileEvidence(scope,[{...source}],[
      {...shared,source:'execution_scan',item_key:'summary',facts:{complete,ambiguous:false,count:1,set_key:kisSetKey(scope,[key])}},
      {...shared,source:'execution',item_key:key,facts:{exchange:'KRX',symbol:source.symbol,side:source.side,quantity:source.qty,
        remaining:0,filled:1,status:'filled',amount:1050,original_key:null,branch_key:kisBranchKey(scope,'6'),
        ambiguous:false,ord_tmd:'090100',...fault}},
    ]);
    assert.equal(result.orders[0].receipt,null);
    const out=buildPeriods({balances:[balance(7),end,balance(9,[kr(3,3400)])],orders:result.orders,reviews:[],
      indices:[],asOf:new Date(day(10)),evidence:result.summary});
    assert.doesNotMatch(JSON.stringify(out),/000935|branch_key|item_key/);
    return out.days;
  }
  const days=check();
  assert.equal(days[1].positions[0].pnlKrw,250);
  assert.equal(days[2].positions[0].pnlKrw,100);
  assert.equal(days[1].evidence?.KR?.matched,1);
  for(const fault of [{remaining:1},{amount:1040},{ambiguous:true},{branch_key:null},{side:'sell'},{original_key:'correction'}])
    assert.equal(check(fault)[1].positions[0].pnlKrw,null);
  assert.equal(check({},false)[1].positions[0].pnlKrw,null);
});
test('matched US trade with a provable KST interval reports only a USD result until KRW settlement',()=>{
  const a=balance(7,[us(1300)]),b=balance(8,[{...us(1350),quantity:2,marketValue:106,valueKrw:143100}],1350);
  const o:Order={...order,market:'US',exchange:'NASD',symbol:'ABC',day:day(7),amount:51.45,
    created:new Date(day(7)+'T16:01Z'),observed:new Date(day(7)+'T16:03Z'),history:'matched'};
  const row=run([a,b],[o]).days[1].positions[0];
  assert.equal(row.pnlKrw,null);
  assert.ok('pnlUsd' in row&&row.pnlUsd===4.55);
  for(const change of [{external:true},{history:'conflict' as const},{created:new Date(day(7)+'T14:40Z')}]){
    assert.equal('pnlUsd' in run([a,b],[{...o,...change}]).days[1].positions[0],false);
  }
});
test('one exact external duplicate is collapsed only for a complete independent broker match',()=>{
  const scope='test-duplicate';
  const local={...order,exchange:'NASD',market:'US' as const,symbol:'ABC',broker_id:'00012345',branch:'002'};
  const external={...local,external:true,broker_id:'12345',branch:'2'};
  const key=kisOrderKey(scope,'US',local.day,local.broker_id);
  const shared={market:'US' as const,day:local.day,valuation_at:null,observed_at:new Date(day(9))};
  const scan={...shared,source:'execution_scan',item_key:'summary',facts:{complete:true,ambiguous:false,count:1,set_key:kisSetKey(scope,[key])}};
  const entry={...shared,source:'execution',item_key:key,facts:{exchange:'NASD',symbol:local.symbol,side:local.side,
    quantity:local.qty,remaining:0,filled:1,status:'filled',amount:1050,original_key:null,
    branch_key:kisBranchKey(scope,'2'),ambiguous:false,ord_tmd:'130100'}};
  const rows=[scan,entry];
  const result=reconcileEvidence(scope,[local,external],rows);
  assert.equal(result.orders.length,1);
  assert.equal(result.orders[0].history,'matched');
  assert.equal(result.orders[0].external,false);
  assert.equal(result.summary.get(local.day)?.US?.duplicates,1);
  assert.equal(local.history,undefined);
  assert.equal(external.external,true);
  for(const patch of [{broker_id:'12346'},{day:day(7)},{branch:null},{branch:'3'},{symbol:'DEF'},{side:'sell'},
     {status:'partial'},{qty:4},{filled:0},{amount:1051},{observed:new Date(day(10))}]){
    assert.equal(reconcileEvidence(scope,[local,{...external,...patch}],rows).orders.length,2);
  }
  for(const sources of [[],[entry],[{...scan,facts:{...scan.facts,complete:false}},entry]])
    assert.equal(reconcileEvidence(scope,[local,external],sources).orders.length,2);
  assert.equal(reconcileEvidence(scope,[local,external,external],rows).orders.length,3);
  assert.equal(reconcileEvidence(scope,[local,local,external],rows).orders.length,3);
});
test('a later matched US order on the same exchange day cannot erase the earlier KST interval',()=>{
  const buy:Order={...order,market:'US',symbol:'ABC',exchange:'NASD',day:day(7),amount:100,history:'matched',
    created:new Date(day(7)+'T14:35Z'),observed:new Date(day(7)+'T14:36Z')};
  const buys=[buy,{...buy,amount:120,created:new Date(day(7)+'T16:35Z'),observed:new Date(day(7)+'T16:36Z')}];
  const end={...us(1300,260),quantity:2};
  const out=run([balance(6,[]),balance(7,[us(1300,110)]),balance(8,[end])],buys);
  assert.deepEqual(out.days.slice(1).map(x=>x.positions[0]).map(r=>'pnlUsd' in r?r.pnlUsd:null),[10,30]);
});
test('database selects last available daily balance and one cumulative observation per order',{skip},()=>inDatabase(async c=>{
  for(const v of [balance(7),balance(8,[kr(3,3300)])])
    await c.query('INSERT INTO valuations(as_of,holdings,fx,account_details,recorded_at) VALUES($1,$2,$3,$4,$1)',
      [v.at,JSON.stringify(v.holdings),v.fx,v.account_details]);
  await c.query(`INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date,created_at,updated_at,broker_id)
    VALUES('TS','KR','005930','KRX','buy',1,1050,0,0,'open','2026-12-08','2026-12-08T00:01:00Z','2026-12-08T00:01:10Z','test')`);
  await c.query("UPDATE orders SET status='filled', filled=1,filled_amount=1050,updated_at='2026-12-08T00:02:00Z' WHERE id='TS'");
  const reader=await c.connect();
  try{
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result=await periodPerformance(reader,new Date('2026-12-09T00:01Z'));
    assert.equal(result.days.find(d=>d.day==='2026-12-08')?.positions.find(p=>p.id==='KR:005930')?.pnlKrw,250);
  }finally{
    await reader.query('ROLLBACK');
    reader.release();
  }
}));
