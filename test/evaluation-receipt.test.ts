import {test} from 'node:test';
import assert from 'node:assert/strict';
import {skip,inDatabase} from './support/ontology.ts';
import {loadEvaluationData} from '../src/evaluation-data.ts';

test('account snapshots never borrow a later broker receipt and ignore pre-order observations',
 {skip},()=>inDatabase(async admin=>{
    await admin.query(`
      INSERT INTO candidates(id,market,symbol,exchange,name,side,quantity,price,reason,origin,source,trading_date,created_at)
        VALUES ('C','US','AMD','NASD','AMD','sell',5,100,'근거','strategy','preopen','2026-11-02','2026-11-02 14:15Z');
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,trading_date,created_at,updated_at,status,cost_basis)
        VALUES ('O','C','US','AMD','NASD','sell',5,100,'2026-11-02','2026-11-02 14:31Z','2026-11-02 14:31Z','partial',90);
      UPDATE orders SET filled=1,filled_amount=102,updated_at='2026-11-02 14:32Z' WHERE id='O';
      UPDATE orders SET broker_id='secret',updated_at='2026-11-02 14:33Z' WHERE id='O';`);
    const read=async(minute:number)=>(await loadEvaluationData(admin,'2026-11-02T14:'+minute+':00Z')).orders[0];
    assert.equal((await read(32)).receipt,false);
    assert.equal((await read(33)).receipt,true);
    assert.doesNotMatch(JSON.stringify(await read(33)),/secret/);
    await admin.query(`DELETE FROM report_order_states;
      INSERT INTO report_order_states(origin,order_id,observed_at,status,filled)
        VALUES ('app','O','2026-11-02T14:21Z','filled',5)`);
    assert.equal((await read(33)).status,null);
    assert.equal((await read(33)).filled,0);
    assert.equal((await read(33)).receipt,false);
}));
