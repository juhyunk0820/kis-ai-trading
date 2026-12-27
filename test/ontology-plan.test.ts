import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readPlan,readDecision,indexPlans,planHealth} from '../src/ontology-plan.ts';

test('missing plan, rejected response, directional and market holds remain separate',{skip},()=>inDatabase(async db=>{
  const day='2026-12-28',market='US',marker='plan-US-'+day;
  const event={market,day,marker,selectedAt:'2026-12-28T14:00:00Z',decidedAt:'2026-12-28T14:01:00Z',
    call:{model:'fixture'},holdReasons:{buy:'',sell:'매도 보류'},inputs:['buy','hold','unselected','invalid'].map((kind,i)=>({
      ref:'S'+(i+1),symbol:['AAPL','AMD','AVGO','XYZ'][i],side:i<=1?'buy':null,kind,closeDay:'2026-12-24',
      candidateId:i?null:'D-A',quantity:i?null:3,effectiveQuantity:i?null:3,evidence:['n1','n2']}))};
  await db.query("INSERT INTO worker_state(key,value) VALUES ($1,'{}'),('plan-US-2026-12-24','{}')",[marker]);
  assert.equal((await readPlan(db,market,day)).capture,'missing');
  await db.query("INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,$2,$3,$4)",[marker,market,day,JSON.stringify(event)]);
  await indexPlans(db);await indexPlans(db);
  const current=await readPlan(db,market,day);
  assert.deepEqual(current.entries.map(x=>x.kind),['buy','hold','unselected','invalid','market_hold']);
  assert.equal((await readDecision(db,current.entries[0].ref))?.delivery,'missing');
  assert.equal((await readDecision(db,current.entries[4].ref))?.reason,'매도 보류');
  assert.equal((await db.query('SELECT count(*) FROM ontology_decisions')).rows[0].count,'5');
  const [h]=await planHealth(db);
  assert.deepEqual([h.total,h.indexed,h.missing,h.verified],[2,1,1,0]);
  await db.query("UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs,1,ref}',to_jsonb('S1'::text))");
  assert.equal((await readPlan(db,market,day)).capture,'invalid');
  assert.equal(await readDecision(db,current.entries[0].ref),null);
}));
