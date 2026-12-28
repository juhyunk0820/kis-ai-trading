import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {executionFor,type Target} from '../src/ontology-lineage.ts';

test('order timeline uses exact app candidate, day and last cumulative correction, without inventing receipts',{skip},()=>inDatabase(async db=>{
  const target:Target={candidateId:'C',symbol:'AAPL',side:'buy',market:'US',day:'2026-11-02',exchange:'NASD',blocked:null};
  await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,source,created_at)
    VALUES('C','US','AAPL','애플','NASD','2026-11-02','buy',5,10,'test','preopen','2026-11-02T13:00Z')`);
  const at=(minute:number)=>new Date('2026-11-02T14:'+minute+'Z');
  assert.equal((await executionFor(db,target,at(30))).status,'not_observed');
  await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date,created_at,updated_at)
    VALUES('O','C','US','AAPL','NASD','buy',5,10,'open','2026-11-02','2026-11-02T14:30Z','2026-11-02T14:30Z');
    INSERT INTO report_order_states(origin,order_id,observed_at,status,filled) VALUES
      ('app','O','2026-11-02T14:31Z','partial',2),
      ('app','O','2026-11-02T14:32Z','filled',5),
      ('app','O','2026-11-02T14:32Z','partial',4),
      ('broker','O','2026-11-02T14:32Z','open',0)`);
  for(const [t,qty] of [[30,0],[31,2],[32,4]]){
    const r=await executionFor(db,target,at(t));
    assert.equal(r.filled,qty);
    assert.equal(r.status,'uncertain');
    assert.equal(r.receipt,false);
  }
  assert.equal((await executionFor(db,{...target,symbol:'NVDA'},at(33))).status,'unlinked');
  assert.equal((await executionFor(db,{...target,day:'2026-11-03'},at(33))).status,'unlinked');
  assert.equal((await executionFor(db,{...target,allowed:3},at(33))).status,'unlinked');
  assert.equal((await executionFor(db,{...target,price:3},at(33))).status,'unlinked');
  assert.equal((await executionFor(db,{...target,decidedAt:at(31).toISOString()},at(33))).status,'unlinked');
  await db.query("UPDATE orders SET quantity=6 WHERE id='O'");
  assert.equal((await executionFor(db,target,at(33))).status,'unlinked');
}));
