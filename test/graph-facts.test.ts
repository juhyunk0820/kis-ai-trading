import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gatherFacts} from '../src/graph-facts.ts';
import {resolveAnchor} from '../src/graph-anchor.ts';
test('G05/06/13–16 · 체결 시점과 귀속, 미선정과 시장 보류, 원본 없는 판단',{skip},()=>inDatabase(async c=>{
  const day='2024-12-03',market='US',marker='plan-US-'+day;
  const at=(m:number)=>new Date(day+'T14:'+String(m).padStart(2,'0')+':00Z');
  const event={market,day,marker,selectedAt:at(0),decidedAt:at(2),call:{model:'fixture'},
    holdReasons:{buy:'',sell:'매도 보류'},inputs:[{ref:'S1',symbol:'NVDA',exchange:'NAS',kind:'buy',side:'buy',candidateId:'C',evidence:[]},
      {ref:'S2',symbol:'AMD',kind:'unselected',candidateId:null,evidence:[]}]};
  await c.query("INSERT INTO worker_state(key,value,updated_at) VALUES ($1,'{}',$2)",[marker,at(3)]);
  await c.query('INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES ($1,$2,$3,$4,$5)',[marker,market,day,event,at(4)]);
  await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,reason,origin,source,created_at)
    VALUES('C','US','NVDA','NVDA','NAS',$1,'buy','test','strategy','preopen',$2),('AX','US','NVDA','NVDA','NAS',$1,'buy','test','owner_chat',null,$2)`,[day,at(3)]);
  await c.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,trading_date,side,quantity,price,status,created_at,updated_at,filled)
    VALUES('O','C','US','NVDA','NAS',$1,'buy',5,50,'partial',$2,$3,2),('AXO','AX','US','NVDA','NAS',$1,'buy',5,50,'filled',$2,$2,5)`,[day,at(30),at(35)]);
  await c.query("UPDATE orders SET status='filled',filled=5,updated_at=$1 WHERE id='O'",[at(45)]);
  await c.query("UPDATE report_order_states SET has_receipt=true WHERE origin='app' AND order_id IN ('O','AXO')");
  await c.query("INSERT INTO report_order_states(origin,order_id,observed_at,status,filled) VALUES('app','O',$1,'filled',5)",[at(29)]);
  await c.query("INSERT INTO order_proposals(candidate_id,code,reason,status,created_at,decided_at) VALUES('C','order','test','dismissed',$1,$2)",[at(7),at(9)]);
  const ask=async(m:number,ref?:string)=>gatherFacts(c,{market,day,at:at(m),symbols:ref?['NVDA']:['NVDA','AMD'],question:'체결 결과',purpose:'graph_read',anchor:ref?await resolveAnchor(c,ref,at(m)):null});
  assert.equal((await ask(8)).find(f=>f.field==='state')?.value,'처리 대기');
  assert.equal((await ask(9)).find(f=>f.field==='state')?.value,'거부');
  const early=await ask(31);
  const {syntheticPair}=await import('./support/graph-pair.ts');
  await syntheticPair('fill',day,at(35),()=>ask(35,'order:O'));
  assert(early.some(f=>f.field==='fillGap'));
  assert(!early.some(f=>f.field==='filled'));
  assert(early.some(f=>f.field==='deliveryGap'));
  assert(early.some(f=>f.subject==='AMD'&&f.value==='미선정'));
  assert(early.some(f=>f.subject==='시장 매도'&&f.value==='시장 전체 보류'));
  for(const [minute,filled] of [[35,2],[45,5]]){
    const facts=await ask(minute);
    assert.deepEqual(facts.filter(f=>f.field==='filled').map(f=>[f.value,f.root]),[[filled,'order:O']]);
    assert(facts.every(f=>Date.parse(f.knownAt)<=+at(minute)));
  }
  const owner=await ask(35,'order:AXO');
  assert.equal(owner.find(f=>f.field==='filled')?.value,5);
  assert(!owner.some(f=>f.field==='decision'));
  await c.query("UPDATE report_order_states SET has_receipt=false WHERE origin='app'");
  for(const facts of [await ask(45),await ask(45,'order:AXO')]){
    assert(!facts.some(f=>f.field==='filled'));
    assert(facts.some(f=>f.field==='fillGap'));
  }
}));
