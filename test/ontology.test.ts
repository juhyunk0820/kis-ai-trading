import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {decisionKey,privateRef,ontologyKinds,bindScope,ScopeError} from '../src/ontology.ts';
import {parseRef,refKinds} from '../src/semantic/refs.ts';

test('private ontology refs never extend the 13 public kinds',()=>{
  assert.equal(refKinds.length,13);
  for(const k of Object.keys(ontologyKinds)){
    const id=k==='decision'?'plan-KR-2026-12-28:S1':k==='plan'?'plan-US-2026-12-28':k==='observation'?'13':randomUUID();
    assert.equal(parseRef(k+':'+id),null);
    assert.equal(privateRef(k+':'+id)?.id,id);
  }
  for(const x of ['S1','decision:plan-US-2026-02-30:S1','decision:plan-KR-2026-12-28:S0','decision:plan-US-2026-12-28:S1:a'])assert.equal(decisionKey(x),null);
  assert.equal(decisionKey('decision:plan-US-2026-12-28:market-sell')?.input,'market-sell');
});
test('scope rejects a different mode, deployment or account generation',{skip},()=>inDatabase(async db=>{
  const id=await bindScope(db);
  assert.equal(await bindScope(db,true),id);
  for(const column of ["mode='paper'","production=NOT production","binding='changed'"]){
    const c=await db.connect();
    try{
      await c.query('BEGIN');
      await c.query('UPDATE ontology_scope SET '+column);
      await assert.rejects(bindScope(c,true),ScopeError);
      await c.query('ROLLBACK');
    }finally{c.release()}
  }
}));
