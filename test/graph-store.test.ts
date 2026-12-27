import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Fact} from '../src/graph-facts.ts';
import {reserveGraph,finishGraph,failGraph} from '../src/graph-store.ts';

test('AX 근거 저장 · 동시 예약, 범위/요청 지문, 시각, 원자성, 원문 비보관과 만료',{skip},()=>inDatabase(async db=>{
  const scope='a'.repeat(64), other='b'.repeat(64), hash='c'.repeat(64), proof='d'.repeat(64);
  const id='sample-order-1234',at=new Date('2026-11-02T15:00Z');
  const args=[scope,id,hash,at] as const;
  const pair=await Promise.all([reserveGraph(...args),reserveGraph(...args)]);
  assert.equal(pair.filter(r=>r.fresh).length,1);
  assert.equal(pair[0].status,'pending');
  await assert.rejects(reserveGraph(scope,id,proof,at),/graph_conflict/);
  await assert.rejects(reserveGraph(scope,id,hash,new Date(Date.now()+50000)),/graph_key/);
  assert((await reserveGraph(other,id,hash,at)).fresh);
  await failGraph(other,id);
  assert.equal((await reserveGraph(other,id,hash,at)).status,'failed');
  const f:Fact={subject:'private-symbol',field:'edition',label:'private-label',value:'private-content',unit:'',
    path:['private-order','https://private.invalid'],root:'private-root',knownAt:at.toISOString(),group:'document',revision:1};
  const links=[{id:'S1',factIds:['F1']}];
  const finish=(fact:Fact=f,claims=links)=>finishGraph(scope,id,proof,['F1'],[fact],claims,
    {callId:'7001',model:'example-model',inputHash:hash});
  await assert.rejects(finish({...f,knownAt:new Date(+at+1).toISOString()}),/graph_proof/);
  await assert.rejects(finish(f,[{id:'S1',factIds:['F1','F1']}]),/duplicate key/);
  assert.equal((await db.query('SELECT * FROM ax_evidence_facts')).rowCount,0);
  assert.equal((await reserveGraph(...args)).status,'pending');
  await finish();
  await assert.rejects(finish(),/graph_conflict/);
  await failGraph(scope,id);
  const saved=await reserveGraph(scope,id,hash,new Date());
  assert.deepEqual(saved,{fresh:false,status:'done',asOf:at,proofHash:proof,ordered:['F1'],model:'example-model'});
  const logs=(await db.query(`SELECT row_to_json(r),to_jsonb(f) AS facts,to_jsonb(c) AS claims
    FROM ax_evidence_runs r JOIN ax_evidence_facts f ON f.run_id=r.id JOIN ax_evidence_claims c USING(run_id,fact_id)`)).rows;
  assert.equal(logs.length,1);
  assert.equal(logs[0].claims.claim_id,'S1');
  assert.equal(logs[0].facts.revision,1);
  assert.doesNotMatch(JSON.stringify(logs),/private|https|sample-order/);
  await db.query("UPDATE ax_evidence_runs SET expires_at=now()-interval '1 second'");
  await assert.rejects(reserveGraph(...args),/graph_conflict/);
  const {initDb}=await import('../src/db.ts');
  await initDb();
  for(const table of ['ax_evidence_runs','ax_evidence_facts','ax_evidence_claims']){
    assert.equal((await db.query('SELECT 1 FROM '+table)).rowCount,0);
  }
}));
