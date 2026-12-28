import {test} from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error Shared browser module runs in WebView2 and the dashboard.
import {prepare,measure,ACCOUNT,recentWindow,preset,monthBounds,benchmark} from '../web/performance-model.js';
const id='KR:005930';
function day(n:number,amount:number,pnl:number|null,stock:number,stockPnl:number|null,buys=0,sales=0){
  const day='2026-02-0'+n;
  return {day,at:day+'T13:00Z',partial:false,account:{assetsKrw:amount+50,valueKrw:amount,basis:'review',
    pnlKrw:pnl,externalKrw:n===2?200:0,returnPct:pnl===null?null:pnl/(n===2?1000:1300)*100},
    indices:{KOSPI:n===2?null:100+n},positions:[{id,quantity:1,valueKrw:stock,pnlKrw:stockPnl,
      grossBuysKrw:buys,grossSalesKrw:sales,returnPct:stockPnl===null?null:stockPnl}]};
}
const series=()=>[day(1,1000,null,200,null),day(2,1300,100,340,40,100),day(3,1170,-130,240,-20,0,80)];
const data=(days=series())=>prepare({days,symbols:[{id}]});
test('account chains flow-adjusted returns separately from asset change and includes expenses only once',()=>{
 const d=data(), r=measure(d,ACCOUNT,d.first,d.last);
 assert.equal(r.external,200);assert.equal(r.delta,170);assert.equal(r.pnl,-30);
 assert.ok(Math.abs(r.rate+1)<1e-8);assert.ok(Math.abs(r.drawdown+10)<1e-8);
 assert.equal(measure(d,ACCOUNT,'2026-02-02',d.last).pnl,-130);
});
test('a known intraday flow allows a net amount without fabricating a return or drawdown',()=>{
 const rows=series();
 Object.assign(rows[1].account,{returnPct:null,rateReason:'장중 입출금'});
 const d=data(rows), r=measure(d,ACCOUNT,d.first,d.last);
 assert.equal(r.pnl,-30);assert.equal(r.rate,null);assert.equal(r.drawdown,null);
 assert.match(r.rateReason,/장중 입출금/);
 assert.equal(r.series[1].pnl,100);
 assert.equal(r.series[2].rate,null);
 assert.ok(Math.abs(measure(d,ACCOUNT,rows[1].day,d.last).rate+10)<1e-8);
});
test('matched purchases and sales use gross invested capital, not an unadjusted end balance',()=>{
 const d=data(),r=measure(d,id,d.first,d.last);
 assert.equal(r.delta,40);assert.equal(r.pnl,20);assert.equal(r.buys,100);
 assert.ok(Math.abs(r.rate-20/300*100)<1e-8);
 assert.equal(r.series[1].pnl,40);
});
test('missing information holds the requested result, never shortens range, never treats null as zero',()=>{
 const rows=series(); rows[1].account.pnlKrw=null;rows[1].positions=[];
 const d=data(rows);
 assert.equal(measure(d,ACCOUNT,d.first,d.last).pnl,null);
 assert.equal(measure(d,ACCOUNT,d.first,d.last).delta,170);
 assert.equal(measure(d,id,d.first,d.last).rate,null);
 assert.equal(measure(d,id,'2026-01-01',d.last).delta,null);
 assert.deepEqual(recentWindow(d,ACCOUNT),['2026-02-02','2026-02-03']);
 assert.equal(measure(data([rows[0],rows[2]]),ACCOUNT,d.first,d.last).rate,null);
 assert.equal(benchmark(d,'KOSPI',d.first,d.last)[1].rate,null);
});
test('KST calendar month bounds, leap years and incomplete ending statement',()=>{
 assert.equal(preset('2024-03-31','1'),'2024-02-29');
 const rows=series();rows[2].partial=true;const d=data(rows);
 assert.deepEqual(monthBounds(d,'2026-02'),['2026-01-31','2026-02-03']);
 assert.equal(measure(d,ACCOUNT,d.first,d.last).pnl,null);
});
test('confirmed entry and final exit are visible only on reconciled intervals',()=>{
 const rows=series(); rows[0].positions=[];
 rows[1].positions=[{...rows[1].positions[0],valueKrw:320,pnlKrw:20,grossBuysKrw:300}];
 rows[2].positions=[{...rows[2].positions[0],quantity:0,valueKrw:0,grossSalesKrw:350,pnlKrw:30}];
 const d=data(rows),r=measure(d,id,d.first,d.last);
 assert.equal(r.pnl,50);assert.equal(r.quantity,0);
 assert.ok(Math.abs(r.rate-100/6)<1e-8);
 assert.deepEqual(r.series.map((s:{value:number})=>s.value),[0,320,0]);
 rows[1].positions[0].pnlKrw=null;
 const incomplete=measure(data(rows),id,d.first,d.last);
 assert.equal(incomplete.first,null);assert.equal(incomplete.rate,null);
});
test('a correction that breaks account reconciliation keeps the end point pending',()=>{
 const rows=series();rows[2].account.valueKrw+=1;
 const d=data(rows),r=measure(d,ACCOUNT,d.first,d.last);
 assert.equal(r.pnl,null);assert.equal(r.series.at(-1).rate,null);
 assert.equal(r.delta,170);
});
