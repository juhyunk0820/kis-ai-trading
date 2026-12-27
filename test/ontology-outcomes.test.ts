import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('only published, scope-bound evaluation and unrelated orders at their own cutoff',{skip},async t=>{
  const root=await mkdtemp(join(tmpdir(),'onto-outcome-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.DATA_DIR=root;
  const {orderSources,decisionOutcomesForView}=await import('../src/ontology-outcomes.ts');
  const {publishEvaluation}=await import('../src/evaluation-store.ts');
  const {syntheticEvaluation}=await import('../src/evaluation-fixture.ts');
  const {scoreOutcomes,linkOutcomes}=await import('../src/evaluation.ts');
  await inDatabase(async db=>{
    const input=syntheticEvaluation();
    const id='US/2026-11-02/S1',now=new Date();
    assert.equal(await decisionOutcomesForView(id,now),null);
    const revision=await publishEvaluation(join(root,'evaluations','fixture'),input,scoreOutcomes(input,linkOutcomes(input)));
    assert.equal(await decisionOutcomesForView(id,new Date(Date.parse(input.asOf)-1)),null);
    const result=await decisionOutcomesForView(id,new Date(input.asOf));
    assert.equal(result?.revision,revision);
    assert.deepEqual(result?.rows.map(r=>r.horizon),[1,5,20]);
    assert.equal(result?.rows[0].benchmark,'SP500');
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,origin,source)
      SELECT id,'US','AAPL','시험','NASD','2026-11-02','buy',2,100,'시험',origin,source
      FROM (VALUES ('AXB-21-1','owner_chat',null),('A','strategy','adopted'),('S','signal',null),('P','strategy','preopen')) c(id,origin,source);
      INSERT INTO orders(id,candidate_id,market,symbol,exchange,trading_date,side,quantity,price,filled,status)
        VALUES('o','A','US','AAPL','NASD','2026-11-02','buy',2,100,1,'partial');
      INSERT INTO external_order_observations(id,market,trading_date,broker_id,symbol,side,quantity,filled,status,classification)
        VALUES('o','US','2026-11-02','private-number','AAPL','sell',10,5,'partial','external');
      INSERT INTO chat_messages(id,question,answer,sources) VALUES(21,'private','private','[]');
      INSERT INTO chat_actions(message_id,account_mode,payload,title,description,confirm_label,expires_at)
        VALUES(21,'fixture','{"kind":"batch"}','private','private','private',now());
      INSERT INTO chat_action_items(message_id,seq,title,description,payload,state) VALUES
        (21,1,'','','{"kind":"order","market":"US","symbol":"AAPL","day":"2026-11-02","side":"buy"}','done'),
        (21,2,'','','{"kind":"report","market":"US"}','done');
      INSERT INTO reports(id,title,body,as_of) VALUES('R-AX-21-2','private','private',now())`);
    const sources=()=>orderSources(db,'US','2026-11-02','AAPL',new Date(Date.now()+10000));
    const paths=await sources();
    assert.deepEqual(paths.map(r=>r.source).sort(),['adopted','external','owner_chat','signal']);
    assert.deepEqual(paths.find(r=>r.source==='owner_chat')?.reports,['report:R-AX-21-2']);
    assert.equal(paths.find(r=>r.source==='external')?.filled,5);
    assert.equal(paths.find(r=>r.source==='adopted')?.filled,1);
    assert.doesNotMatch(JSON.stringify(paths),/private/);
    assert.deepEqual(await orderSources(db,'US','2026-11-02','AAPL',new Date(0)),[]);
    await db.query("UPDATE chat_actions SET account_mode='paper'");
    assert.deepEqual((await sources()).find(r=>r.source==='owner_chat')?.reports,[]);
  });
});
