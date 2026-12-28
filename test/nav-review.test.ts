import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluatePortfolio,reviewedPeriod,type PortfolioInput} from '../src/evaluation-portfolio.ts';
import {applyReview,parseReview} from '../src/nav-review.ts';

const raw=(day:string):PortfolioInput[number]=>({
  day,valuationAt:day+'T14:59:00.000Z',navKrw:null,usdExposure:false,fx:null,fxSource:null,externalKrw:null,
  costsIncluded:null,flowAtEnd:null,riskFreeDaily:null,
});
const base={navKrw:1000,feesKrw:0,taxKrw:0,outstandingKrw:0,depositKrw:0,withdrawalKrw:0,timing:'none' as const,usdExposure:false,fx:null};
const r=(day:string,ch:Record<string,unknown>={})=>{
  const row=raw(day);
  return applyReview(row,{...parseReview({...base,...ch},row),revision:1,reviewedAt:'2026-12-07T00:00:00.000Z'});
};
const a=r('2026-12-01');
const b=r('2026-12-02',{navKrw:1405,feesKrw:8,taxKrw:2,outstandingKrw:5,depositKrw:505,withdrawalKrw:5,timing:'end'});
const c=r('2026-12-03',{navKrw:1480,feesKrw:3,taxKrw:1,withdrawalKrw:200,timing:'end'});
test('deduct the outstanding balance only once, use net NAV for the next day, exclude starting-day costs',()=>{
  const p=reviewedPeriod([raw('2026-11-30'),a,b,c])!;
  assert.deepEqual([p.from,p.to,p.feesKrw,p.taxKrw,p.externalKrw,p.netPnlKrw],['2026-12-01','2026-12-03',11,3,300,180]);
  assert.ok(Math.abs(p.returnPct!-8)<1e-10);
  assert.ok(Math.abs(p.drawdownPct!+10)<1e-10);
  assert.equal(evaluatePortfolio([raw('2026-11-30'),a,b,c]).returnPct,null);
  assert.equal(evaluatePortfolio([a,b,c]).riskAdjusted,null);
  const paid=r('2026-12-03',{navKrw:1400});
  assert.equal(evaluatePortfolio([b,paid]).returnPct,0);
  assert.equal(reviewedPeriod([b,paid])!.feesKrw,0);
});
test('timing is mandatory even for offsetting transfers, missing days never get bridged',()=>{
  const x=r('2026-12-02',{depositKrw:100,withdrawalKrw:100,timing:'intraday'});
  assert.equal(reviewedPeriod([a,x])!.returnPct,null);
  assert.match(reviewedPeriod([a,x])!.reason!,/입출금/);
  assert.equal(reviewedPeriod([a,c])!.returnPct,null);
  assert.equal(reviewedPeriod([a,raw(b.day),c])!.netPnlKrw,null);
  assert.equal(reviewedPeriod([a,b,raw(c.day)])!.returnPct,null);
  assert.equal(reviewedPeriod([]),null);
  assert.equal(evaluatePortfolio([a,r(b.day,{outstandingKrw:10})]).returnPct,null);
});
test('no implicit zero, false FX denial, invalid amount, forged valuation or inconsistent timing is accepted',()=>{
  for (const edit of [{feesKrw:null},{feesKrw:''},{feesKrw:1.234},{feesKrw:NaN},{navKrw:0},{navKrw:1e16},
    {taxKrw:-1},{outstandingKrw:1001},{timing:'end'},{depositKrw:1},{withdrawalKrw:-1},{usdExposure:true},{fx:1500}]){
    assert.throws(()=>parseReview({...base,...edit},raw(a.day)));
  }
  assert.throws(()=>parseReview(base,{...raw(a.day),navKrw:999}));
  assert.throws(()=>parseReview(base,{...raw(a.day),usdExposure:true}));
  const usd={...raw(a.day),usdExposure:true,fx:1300,fxSource:'KIS'};
  assert.throws(()=>parseReview({...base,usdExposure:true,fx:1400},usd));
  const y=applyReview(usd,{...parseReview({...base,usdExposure:true,fx:1300},usd),revision:1,reviewedAt:'2026-12-07T00:00:00Z'});
  assert.equal(y.navKrw,1000);
  assert.equal(y.fx,1300);
});
