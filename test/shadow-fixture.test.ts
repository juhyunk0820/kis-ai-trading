import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inDatabase,skip} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {replayList} from '../src/quality-replay.ts';
import {readDecision} from '../src/ontology-plan.ts';
import {graphDocs} from '../src/graph-docs.ts';

test('shadow fixtures · 6 isolated sessions verify both the replay and per-edition receipt',{skip},()=>inDatabase(async db=>{
  for(const market of ['KR','US'] as const){
    for(const day of ['2026-12-08','2026-12-09','2026-12-10'])await seedShadow(db,market,day);
  }
  const plans=await replayList();
  assert.equal(plans.length,6);
  for(const {marker,market,day,available,reason} of plans){
    assert(available,marker+' '+reason);
    const d=await readDecision(db,'decision:'+marker+':S1');
    assert(d?.symbol);
    assert.equal(d.delivery,'verified');
    assert.equal(d.documents.length,1);
    assert.equal(d.documents[0].source,'news:SBH-'+marker);
    assert.equal(d.proposed,3);
    const at=new Date(d.marketCutoff);
    const docs=await graphDocs(db,{market,day,at,question:'기사',purpose:'graph_read',symbols:[d.symbol],anchor:null},at);
    assert(docs.some(doc=>doc.edition===d.documents[0].edition));
    assert(docs.some(doc=>doc.source===d.documents[0].source+'-counter'));
    if(market==='US'){
      assert.equal(d.power?.basket?.cashUsd,0);
      assert.equal(d.sent?.buyable,8);
    }
  }
  for(const table of ['orders','candidates','reports','chat_actions'])assert.equal((await db.query('SELECT FROM '+table)).rowCount,0);
}));
