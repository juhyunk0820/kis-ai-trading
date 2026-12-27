import {test} from 'node:test';
import assert from 'node:assert/strict';
import {skip,inDatabase} from './support/ontology.ts';
import {ontologyApi,ontologyRoutes} from '../src/ontology-api.ts';
import {refreshOntology} from '../src/ontology-worker.ts';
import {parseRef} from '../src/semantic/refs.ts';
test('all ontology routes require owner GET and support independent rollback',async()=>{
  for(const route of ontologyRoutes){
    const q=new URLSearchParams();
    assert.equal((await ontologyApi(route,q,false,'GET')).status,403);
    assert.equal((await ontologyApi(route,q,true,'POST')).status,405);
    try{process.env.ONTOLOGY_DISABLED='1';assert.equal((await ontologyApi(route,q,true,'GET')).status,404)}
    finally{delete process.env.ONTOLOGY_DISABLED}
  }
});
test('owner reads filter by market and decision, no MCP reference or withdrawn article leak',{skip},()=>inDatabase(async db=>{
  const get=(path:string,query='')=>ontologyApi(path,new URLSearchParams(query),true,'GET');
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','NVDA','NASD','엔비디아');
    INSERT INTO research(id,market,title,summary,as_of,model_allowed)
      VALUES('SBH-N','WORLD','NVDA 수출','엔비디아 관련 기사',now()-interval '1 hour',true)`);
  await refreshOntology();
  assert.equal((await get('decisions','market=EU')).status,400);
  assert.equal((await get('decisions','market=US&day=2026-02-31')).status,400);
  assert.equal((await get('decisions','market=US')).status,200);
  assert.equal((await get('ontology-health')).status,200);
  const data=await get('listing','market=US&symbol=NVDA');
  assert.equal(data.status,200);
  assert.ok('editions' in data.body);
  const ref=data.body.editions[0].ref;
  assert.equal(parseRef(ref),null);
  assert.equal((await get('edition','ref='+ref)).status,200);
  assert.equal((await get('edition','ref='+ref+'&decision=decision:plan-KR-2026-11-04:S1')).status,404);
  await db.query('UPDATE research SET model_allowed=false');
  assert.equal((await get('edition','ref='+ref)).status,404);
  assert.doesNotMatch(JSON.stringify(await get('listing','market=US&symbol=NVDA')),/수출/);
  await db.query("UPDATE ontology_scope SET binding='rotated'");
  assert.equal((await get('ontology-health')).status,503);
}));
