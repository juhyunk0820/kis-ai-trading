import assert from 'node:assert/strict';
import test from 'node:test';
import { axTools, registerTools, runTool, type AxContext } from '../src/ax-registry.ts';
import { evaluationTool, evaluationToolName } from '../src/evaluation-ax.ts';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';
import { linkOutcomes, scoreOutcomes } from '../src/evaluation.ts';

const input = syntheticEvaluation();
const result = scoreOutcomes(input, linkOutcomes(input));
const revision = 'a'.repeat(64);
const ctx: AxContext = { mode:'fixture',owner:true,ownerChat:true,now:()=>new Date(input.asOf) };
let calls = 0;
registerTools(evaluationTool(async () => {
  calls++;
  return { revision,result,stale:true };
}));
const review = async (q: unknown, who = ctx) => runTool(evaluationToolName, q, who) as Promise<any>;

test('an evaluation requires a real owner chat, including when calling by name', async () => {
  for (const access of [{owner:true,ownerChat:undefined},{owner:true,ownerChat:false},{owner:false,ownerChat:true}]) {
    assert.ok(!axTools(access).some(t=>t.name===evaluationToolName));
    assert.match((await review({},{...ctx,...access})).error, /사용할 수 없는/);
  }
  assert.ok(axTools(ctx).some(t=>t.name===evaluationToolName));
  assert.match((await review({ownerChat:true})).error, /알 수 없는/);
  assert.match((await review({horizon:'2'})).error, /horizon/);
  assert.match((await review({from:'2026-02-30'})).error, /판단일/);
  assert.match((await review({from:'2026-12-31',to:'2026-10-01'})).error, /판단일/);
  assert.equal(calls,0);
  const wrong = await review({},{...ctx,mode:'live'});
  assert.match(wrong.error, /미확정/);
  assert.deepEqual(Object.keys(wrong),['error']);
});

test('a sale can outperform after the sale while realizing a loss before costs', async () => {
  const row = await review({market:'US',symbol:'aapl',from:'2026-11-02',to:'2026-11-02',horizon:'5',sold_loss_after_drop:true});
  assert.equal(row.total,1);
  assert.equal(row.summary.scored,1);
  assert.equal(row.revision,revision);
  assert.equal(row.formula,result.formula);
  assert.equal(row.asOf,input.asOf);
  assert.match(row.sourceLabel,/이전 검증본/);
  assert.match(row.caveat,/미확정/);
  assert.deepEqual(row.range,{first:'2026-11-02',last:'2026-11-02'});
  const [sale]=row.records;
  assert.equal(sale.id,'US/2026-11-02/S2');
  assert.equal(sale.decisionRef,'decision:plan-US-2026-11-02:S2');
  assert.equal(sale.observationRef,'observation:2');
  assert.equal(sale.executionState,'filled');
  assert.equal(sale.executionIssue,null);
  assert.equal(sale.averageFill,202);
  assert.equal(sale.realizedBeforeCosts,-26);
  assert.equal(sale.currency,'USD');
  assert.ok(sale.directionalFillPct>0 && sale.directionalExcessPp>0);
  assert.equal(sale.promptVersion,'example@p3');
  assert.deepEqual(sale.evidence,['demo:daily']);
  assert.ok(!('callId' in sale || 'traceId' in sale || 'order' in sale));
  assert.equal((await review({horizon:'20',sold_loss_after_drop:true})).total,0);
});

test('hold observations and unselected rows stay distinct and pagination pins a single revision', async () => {
  const all=await review({});
  assert.equal(all.total,6);
  assert.equal(all.summary.marketHolds,2);
  assert.equal(all.summary.holds,1);
  assert.equal(all.summary.unselected,1);
  assert.equal(all.summary.scored,2);
  assert.ok(JSON.stringify(all).length<12000);
  assert.equal(all.records.length,5);
  assert.equal(all.nextOffset,5);
  const last=await review({offset:all.nextOffset,revision});
  assert.equal(last.records.length,1);
  assert.equal(last.nextOffset,null);
  assert.match((await review({offset:5})).error,/revision/);
  assert.match((await review({offset:5,revision:'b'.repeat(64)})).error,/변경/);
  const observed=await review({market:'US',kind:'hold'});
  assert.equal(observed.records[0].state,'observed');
  assert.equal(observed.records[0].directionalExcessPp,null);
  assert.equal(observed.records[0].realizedBeforeCosts,null);
  assert.equal((await review({kind:'unselected'})).records[0].state,'excluded');
});

test('the automatic sample excludes legacy and directed data, unavailable evaluations expose no exceptions', async () => {
  const copy=structuredClone(input);
  copy.runs[1].legacy=true;
  copy.orders[0].directed=true;
  copy.orders[1].basis=null;
  const filtered=scoreOutcomes(copy,linkOutcomes(copy));
  const tool=evaluationTool(async()=>({revision,result:filtered,stale:false}));
  const out=await tool.run({},ctx) as any;
  assert.equal(out.excludedLegacy,2);
  assert.equal(out.excludedDirected,1);
  assert.equal(out.summary.auto,1);
  assert.ok(out.records.every((r:{symbol:string})=>r.symbol!=='NVDA'));
  const loss=await tool.run({sold_loss_after_drop:true},ctx) as any;
  assert.equal(loss.total,0);
  assert.equal(loss.salesWithoutBothMetrics,1);
  const broken=evaluationTool(async()=>{throw Error('private-path');});
  assert.doesNotMatch(JSON.stringify(await broken.run({},ctx)),/private-path/);
});
