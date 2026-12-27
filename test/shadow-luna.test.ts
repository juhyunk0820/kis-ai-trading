import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {compareShadow} from '../src/shadow-compare.ts';

test('offline replay of three synthetic Luna pairs keeps evidence and budget fixed except for the counterpoint',()=>{
 const trial=JSON.parse(readFileSync(new URL('../eval/shadow-luna.json',import.meta.url),'utf8'));
 assert.equal(trial.attempts,6);
 assert.equal(trial.responses.length,6);
 assert.equal(trial.samples.length,3);
 assert(trial.synthetic&&trial.orders===0);
 let estimated=0;
 for(const [i,s] of trial.samples.entries()){
   const get=(arm:string)=>{
     const r=trial.responses.find((x:{id:string})=>x.id==='v08-'+i+'-'+arm);
     assert.equal(r.model,'gpt-6-luna');
     estimated+=r.usage.estimatedUsd;
     const {reason,...p}=r.result;
     assert.equal(p.ref,s.ref);
     assert(reason&&s.given&&s.extra);
     return p;
   };
   const original=get('a'),alternative=get('b');
   const [decision]=compareShadow({market:s.market,day:'2026-12-10',requestedAt:'2026-12-10T00:00:00Z',
     budgetUsd:s.budgetUsd??null,items:[{ref:s.ref,symbol:s.symbol,close:s.close,held:s.held,
     buyable:s.brokerBuyableShares??null,estimatedCashShares:s.estimatedCashShares??0,
     buyingPowerCheckedAt:'2026-12-09T23:59:00Z',buyAllowed:true,gate:null,
     original:{...original,blocked:null},evidence:[{ref:'given',relation:'provided'},{ref:'extra',relation:'direct'}]}]},[alternative]);
   assert.deepEqual([decision.before,decision.qtyBefore,decision.after,decision.newBlock,decision.changed],
     [i===2?'sell':'buy',i===0?3:1,'hold',null,true]);
 }
 assert(Math.abs(estimated-trial.estimatedUsd)<1e-9);
});
