import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncIdentities} from '../src/ontology-identity.ts';
import {syncEditions,readEdition} from '../src/ontology-editions.ts';
import {indexTick,searchKnowledge,embedPending} from '../src/knowledge.ts';

test('owner matches follow the listing at cutoff and a withdrawn SBH edition blocks all sibling excerpts',{skip},()=>inDatabase(async db=>{
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','XYZ','NASD','Example');
    INSERT INTO research(id,market,title,summary,as_of,source_url,model_allowed)
      VALUES('SBH-demo','WORLD','XYZ earnings','article',now()-interval '1 hour','https://example.org/demo',true)`);
  await syncIdentities(db);
  await syncEditions(db);
  await indexTick(null);
  const id=(await db.query("SELECT id FROM ontology_editions WHERE source_ref='news:SBH-demo'")).rows[0].id;
  const query=(asOf?:Date)=>searchKnowledge({query:'earnings',symbol:'XYZ',asOf,ownerLinks:true});
  const prior=(await db.query("SELECT clock_timestamp()+interval '1 millisecond' AS t")).rows[0].t;
  await db.query('SELECT pg_sleep(0.005)');
  assert.equal((await query()).length,1);
  await db.query("UPDATE instruments SET name='New issuer' WHERE symbol='XYZ'");
  await syncIdentities(db);
  assert.equal((await query()).length,0);
  assert.equal((await query(prior)).length,1);
  assert.equal((await readEdition(db,id,prior)).mentions.length,1);
  assert.equal((await readEdition(db,id,new Date(Date.now()+5000))).mentions.length,0);
  await db.query(`INSERT INTO research(id,market,title,summary,as_of,source_url,model_allowed)
    VALUES('SBH-new','WORLD','XYZ correction','withdrawn',now(),'https://example.org/demo',false)`);
  assert.equal((await query(prior)).length,0);
  assert.equal((await searchKnowledge({query:'earnings'})).length,0);
  assert.equal(await readEdition(db,id,prior),null);
  assert.equal(await embedPending({model:'mock',apiKey:'unused'},{fetcher:async()=>{throw Error('unexpected network')}}),0);
  await indexTick(null);
  assert.equal((await db.query("SELECT FROM kb_docs WHERE id='news:SBH-demo'")).rowCount,0);
}));
