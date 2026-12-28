import test from 'node:test';
import assert from 'node:assert/strict';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';
import { linkOutcomes, scoreOutcomes,validateResults } from '../src/evaluation.ts';

function score(x=syntheticEvaluation()){
  const v=scoreOutcomes(x,linkOutcomes(x));
  validateResults(x,v);
  return v;
}

test('evaluation discloses exact decision and cumulative observation, and quarantines unverified fills',()=>{
  const x=syntheticEvaluation();
  x.orders[1].observationRef='observation:450';
  const sale=()=>score(x).records.find(r=>r.kind==='sell')!;
  assert.equal(sale().decisionRef,'decision:plan-US-2026-11-02:S2');
  assert.equal(sale().order?.observationRef,'observation:450');
  assert.equal(sale().executionState,'filled');
  x.orders[1].receipt=false;
  assert.equal(sale().executionState,'unconfirmed');
  assert.ok(sale().executionIssue);
  assert.equal(sale().realized,null);
  assert.equal(score(x).stats[0].unconfirmed,1);
  x.orders[1].receipt=true;
  x.orders[1].filled=1;
  assert.equal(sale().realized,null,'a completed order must match its expected quantity');
  x.orders[1].status='partial';
  x.orders[1].amount=202;
  assert.equal(sale().executionState,'partial');
  assert.equal(sale().realized,-13);
  x.orders[1].status='cancelled';
  assert.equal(sale().executionState,'cancelled');
  assert.equal(sale().realized,-13);
  x.orders[1].directed=true;
  assert.equal(sale().executionState,'directed');
  assert.equal(sale().realized,null);
});

test('no attribution for pre-decision, mismatched size, unobserved or duplicate candidate paths',()=>{
  const x=syntheticEvaluation();
  const buy=()=>score(x).records.find(r=>r.kind==='buy')!;
  x.orders[0].observedAt='2026-11-02T12:00:00Z';
  assert.equal(buy().executionState,'unlinked');
  assert.equal(buy().avg,null);
  assert.equal(score(x).stats[0].unlinked,1);
  x.orders[0].observedAt='2026-11-02T20:00:00Z';
  x.orders[0].quantity=7;
  assert.equal(buy().executionState,'unlinked');
  assert.equal(buy().avg,null);
  x.orders.shift();
  assert.equal(buy().executionState,'unobserved');
  x.runs[0].inputs[0].candidateId='AAPL';
  assert.throws(()=>score(x));
  const y=syntheticEvaluation();
  y.orders[0].observationRef=y.orders[1].observationRef;
  assert.throws(()=>score(y));
});

test('blocked decisions and missing cash amounts distinguish no order, execution, and price evidence',()=>{
  const x=syntheticEvaluation();
  x.orders[0].amount=null;
  const buy=()=>score(x).records.find(r=>r.kind==='buy')!;
  assert.equal(buy().executionState,'cancelled');
  assert.equal(buy().avg,null);
  assert.match(buy().executionIssue!,/체결금액/);
  x.orders.shift();
  Object.assign(x.runs[0].inputs[0],{candidateId:null,blocked:'budget',effectiveQuantity:0});
  assert.equal(buy().executionState,'no_order');
  assert.equal(score(x).stats[0].sent,1);
});
const near=(v:number|null,n:number)=>assert.ok(v!==null&&Math.abs(v-n)<1e-8);

test('direction is independent of realized P&L and execution size',()=>{
  const v=score(), buy=v.records.find(r=>r.symbol==='NVDA')!,sell=v.records.find(r=>r.symbol==='AAPL')!;
  assert.equal(buy.avg,101);
  assert.equal(buy.order?.filled,3);
  near(buy.levels[1].relative,4);
  near(buy.levels[1].mark,100*5/101);
  near(sell.levels[1].relative,7);
  assert.equal(sell.realized,-26);
  assert.equal(sell.levels[2].day,'2026-11-30');
  const s=v.stats[1];
  assert.deepEqual([s.inputs,s.marketHolds,s.holds,s.unselected,s.proposals,s.accepted,s.filled,s.full],[4,2,1,1,2,2,2,1]);
  assert.equal(v.groups.length,2);
  for(const r of v.records.filter(r=>!r.order))for(const l of r.levels){
    assert.equal(l.relative,null);assert.equal(l.mark,null);
    assert.equal(l.state,r.kind==='unselected'?'excluded':'observed');
  }
});
test('a rewritten first-day bar cannot be compared to an unadjusted fill',()=>{
  const x=syntheticEvaluation();
  x.prices.find(p=>p.symbol==='NVDA')!.revision=2;
  const row=score(x).records.find(r=>r.symbol==='NVDA')!;
  assert.equal(row.levels[1].mark,null);
  assert.equal(row.levels[1].state,'adjustment');
});
test('no price roll-forward, open recovery leakage, or fictitious fills',()=>{
  const x=syntheticEvaluation();
  x.prices=x.prices.filter(p=>!(p.symbol==='SP500'&&p.day==='2026-11-06'));
  x.orders[0].filled=0;x.orders[0].amount=null;x.orders[0].status='open';
  const v=score(x);
  assert.equal(v.stats[1].scored,0);
  assert.equal(v.stats[1].marked,1);
  assert.equal(v.stats[1].mean,null);
  x.runs[0].decidedAt='2026-11-02T14:31:00Z';
  assert.equal(score(x).stats[0].scored,0);
  x.orders[1].directed=true;
  const s=score(x).stats[0];
  assert.deepEqual([s.directed,s.marked,s.mark],[1,0,null]);
});
test('unknown calendar and unreconciled amounts stay unavailable, earlier periods remain valid',()=>{
  const x=syntheticEvaluation();
  x.calendar.US.find(d=>d.day==='2026-11-03')!.unknown=true;
  x.orders[1].status='uncertain';
  const v=score(x);
  const sell=v.records.find(r=>r.kind==='sell')!;
  assert.equal(sell.realized,null);assert.equal(sell.levels[0].mark,null);
  assert.equal(sell.levels[1].state,'calendar');
  assert.equal(v.stats[0].scored,2);
  const y=syntheticEvaluation();y.asOf='2026-11-03T00:00:00Z';
  y.prices=y.prices.filter(p=>Date.parse(p.observedAt)<Date.parse(y.asOf));
  assert.equal(score(y).stats[1].waiting,2);
});
test('quarantine duplicate or mismatched decisions, unsupported price versions and edited results',()=>{
  for(const mutate of [
    (x:ReturnType<typeof syntheticEvaluation>)=>x.runs[0].marker='shadow-US-'+x.runs[0].day,
    (x:ReturnType<typeof syntheticEvaluation>)=>x.runs.push(x.runs[0]),
    (x:ReturnType<typeof syntheticEvaluation>)=>x.orders[0].symbol='OTHER',
    (x:ReturnType<typeof syntheticEvaluation>)=>x.prices[0].adjustment='unknown',
    (x:ReturnType<typeof syntheticEvaluation>)=>x.orders[0].filled=99,
    (x:ReturnType<typeof syntheticEvaluation>)=>x.prices[0].observedAt='2027-01-01',
    (x:ReturnType<typeof syntheticEvaluation>)=>x.runs[0].holdReasons.buy='contradiction',
  ]){
    const x=syntheticEvaluation();mutate(x);assert.throws(()=>score(x));
  }
  const x=syntheticEvaluation(),v=score(x);
  v.stats[0].mean=1234;
  assert.throws(()=>validateResults(x,v));
});
