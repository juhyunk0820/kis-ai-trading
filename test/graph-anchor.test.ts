import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveAnchor} from '../src/graph-anchor.ts';
import {graphTarget} from '../src/graph-target.ts';
import {gatherFacts} from '../src/graph-facts.ts';
import {evidenceFrame,validateClaims} from '../src/graph-claims.ts';
import {fingerprint} from '../src/quality-cases.ts';

test('graph anchor rejects malformed, unrelated and future requests before reading',async()=>{
  const db={query:()=>{throw Error('unexpected query')}};
  for(const raw of ['decision:plan-US-2024-02-30:S1','candidate:','order: a','proposal:!!!','signal:a','report:x',
    'observation:','observation:0','observation:01','observation:-1','observation:9223372036854775808']){
    assert.equal(await resolveAnchor(db,raw,new Date()),null);
  }
  assert.equal(await resolveAnchor(db,'candidate:x',new Date(NaN)),null);
  assert.equal(await resolveAnchor(db,'order:x',new Date(Date.now()+60000)),null);
});

test('anchors are tied to a committed decision, exact candidate, order, proposal or signal as of cutoff',{skip},()=>inDatabase(async c=>{
  const day='2023-12-28',market='US',marker='plan-US-'+day,decision='decision:'+marker+':S1';
  const t=(m:number)=>new Date(day+'T14:'+String(m).padStart(2,'0')+':00Z');
  const lookup=(raw:string,m=50)=>resolveAnchor(c,raw,t(m));
  const event={market,day,marker,selectedAt:t(0),decidedAt:t(2),call:{model:'fixture'},
    holdReasons:{buy:'',sell:'매도 보류'},inputs:[{ref:'S1',symbol:'NVDA',exchange:'NAS',kind:'buy',side:'buy',candidateId:'C',
      effectiveQuantity:1,price:5,reason:'test',evidence:[]},
      {ref:'S2',symbol:'AMD',kind:'unselected',candidateId:null,evidence:[]}]};
  await c.query(`INSERT INTO worker_state(key,value,updated_at) VALUES ($1,'{}',$2)`,[marker,t(3)]);
  await c.query(`INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES ($1,$2,$3,$4,$5)`,
    [marker,market,day,event,t(4)]);
  await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,reason,origin,source,created_at)
    VALUES('C','US','NVDA','NVDA','NAS',$1,'buy','test','strategy','preopen',$2),
          ('AX','US','NVDA','NVDA','NAS',$1,'buy','test','owner_chat',null,$2)`,[day,t(3)]);
  await c.query(`INSERT INTO order_proposals(candidate_id,code,reason,created_at) VALUES ('C','order','test',$1)`,[t(7)]);
  await c.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,trading_date,side,quantity,price,status,created_at)
    VALUES('O','C','US','NVDA','NAS',$1,'buy',1,5,'pending',$2),('AXO','AX','US','NVDA','NAS',$1,'buy',1,5,'pending',$2)`,[day,t(10)]);
  const expected={market,day,symbol:'NVDA',decision,candidate:'C',order:'O'};
  for(const ref of [decision,'candidate:C','proposal:C','order:O'])assert.deepEqual(await lookup(ref),expected);
  assert.equal(await lookup(decision,3),null);
  assert.equal(await lookup('proposal:C',6),null);
  assert.equal(await lookup('proposal:AX'),null);
  assert.equal(await lookup('order:O',9),null);
  assert.equal((await lookup('candidate:C',9))?.order,null);
  assert.deepEqual(await lookup('order:AXO'),{...expected,candidate:'AX',order:'AXO',decision:null});
  assert.equal((await lookup('decision:'+marker+':S2'))?.symbol,'AMD');
  assert.equal(await lookup('decision:'+marker+':market-buy'),null);
  assert.equal((await lookup('decision:'+marker+':market-sell'))?.symbol,null);
  await c.query("UPDATE candidates SET quantity=1,price=5 WHERE id IN ('C','AX')");
  const observe=async(order:string,at:Date|string,status:string,filled:number,receipt:boolean|null,price=5,origin='app')=>{
    const {rows:[r]}=await c.query(`INSERT INTO report_order_states(origin,order_id,observed_at,status,filled,has_receipt,limit_price)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING 'observation:'||sequence AS ref`,[origin,order,at,status,filled,receipt,price]);
    return String(r.ref);
  };
  const first=await observe('O',t(30),'open',0,true);
  const second=await observe('O',t(30),'filled',1,true);
  const us=day+'T14:31:00.123456Z';
  const precise=await observe('O',us,'filled',1,true);
  assert.equal(await lookup(first,29),null);
  for(const ref of [first,second])assert.deepEqual(await lookup(ref),{...expected,observation:ref,observedAt:t(30).toISOString()});
  assert.equal((await lookup(precise))?.observedAt,us);
  assert.equal(await resolveAnchor(c,precise,new Date(us)),null); // JS Date rounds down by 456 µs.
  const target=(question:string,extra={})=>graphTarget(c,{question,...extra},false,t(50));
  for(const d of [await target('어떤 주문의 체결이야? '+first+'.'),await target('체결 근거',{decision:first})]){
    assert('anchor' in d&&d.anchor?.observation===first);
    assert.equal(d.anchor.decision,decision);
    assert.equal(+d.at,+t(30));
  }
  // Two cumulative states can share a timestamp. The requested sequence, not
  // the latest row in that millisecond, must explain the reported fill.
  for(const [ref,filled] of [[first,0],[second,1],[precise,1]] as const){
    const d=await target(ref+' 누적 체결 수량');
    assert('anchor' in d&&d.anchor?.observation===ref);
    const facts=evidenceFrame(await gatherFacts(c,d),d.at);
    const path=[decision,'candidate:C','order:O',ref];
    assert.deepEqual(facts.filter(x=>x.field==='filled').map(x=>[x.path,x.value]),[[path,filled]]);
    assert.deepEqual(facts.find(x=>x.field==='state')?.path,path);
    const claims=validateClaims(facts,facts.map(f=>f.id),fingerprint(facts));
    assert(claims.some(claim=>claim.text.includes('주문 1 주 중 누적 체결 '+filled+' 주')));
  }
  for(const d of [await target(first+' '+second),await target(first,{market:'KR'}),await target('observation:'),
    await target(first,{asOf:t(29).toISOString()})])assert('status' in d&&d.status==='clarify');
  const owner=await observe('AXO',t(35),'filled',1,true);
  assert.deepEqual(await lookup(owner),{...expected,decision:null,candidate:'AX',order:'AXO',observation:owner,observedAt:t(35).toISOString()});
  const directed=await target(owner+' 누적 체결 수량');
  assert('anchor' in directed&&directed.anchor?.observation===owner);
  const separate=evidenceFrame(await gatherFacts(c,directed),directed.at);
  assert.deepEqual(separate.find(f=>f.field==='filled')?.path,['candidate:AX','order:AXO',owner]);
  assert(!separate.some(f=>f.field==='decision'));
  for(const raw of [await observe('O',t(9),'open',0,true),await observe('O',t(33),'partial',1,true),
    await observe('O',t(34),'filled',1,false),await observe('O',t(35),'filled',1,null),
    await observe('O',t(35),'filled',1,true,6),await observe('O',t(35),'filled',1,true,5,'broker'),
    await observe('O',t(36),'filled',2,true),await observe('missing',t(35),'filled',1,true)])
    assert.equal(await lookup(raw),null);
  await c.query("UPDATE candidates SET quantity=2 WHERE id='C'");
  assert.equal(await lookup(first),null);
  await c.query("UPDATE candidates SET quantity=1,reason='다른 근거' WHERE id='C'");
  assert.equal(await lookup(first),null);
  await c.query("UPDATE candidates SET reason='test' WHERE id='C'");
  await c.query("UPDATE evaluation_runs SET event=jsonb_set(event,'{inputs,0,price}','5.01')");
  assert.equal(await lookup(first),null);
  await c.query("UPDATE evaluation_runs SET event=$1",[event]);
  assert.equal((await lookup(first))?.decision,decision);
  await c.query("UPDATE orders SET exchange='NYS' WHERE id='O'");
  assert.equal(await lookup(first),null);
  assert.equal(await lookup('order:O'),null);
  assert.equal(await lookup(decision),null);
  await c.query(`INSERT INTO strategies(id,name,market) VALUES(700,'test','US');
    INSERT INTO strategy_versions(strategy_id,version,rules) VALUES (700,1,'{}')`);
  await c.query(`INSERT INTO signals(id,strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,
    limit_price,trading_date,reason,created_at,expires_at) VALUES (70,700,1,'US','NVDA','NVDA','buy',$1,1,1,1,$1,'test',$2,$3)`,[day,t(10),t(59)]);
  assert.equal(await lookup('signal:70',9),null);
  assert.deepEqual(await lookup('signal:70'),{...expected,candidate:null,order:null,decision:null});
  await c.query(`INSERT INTO signal_decisions(signal_id,decision,candidate_id,decided_at) VALUES(70,'adopt','AX',$1)`,[t(20)]);
  assert.equal(await lookup('signal:70'),null);
  await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,reason,origin,signal_id,created_at)
    VALUES('SIG','US','NVDA','NVDA','NAS',$1,'buy','test','signal',70,$2)`,[day,t(20)]);
  await c.query("UPDATE signal_decisions SET candidate_id='SIG' WHERE signal_id=70");
  assert.equal((await lookup('signal:70',19))?.candidate,null);
  assert.deepEqual(await lookup('signal:70'),{...expected,candidate:'SIG',order:null,decision:null});
}));
