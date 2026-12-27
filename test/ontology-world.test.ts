import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {refreshOntology} from '../src/ontology-worker.ts';
import {indexTick,searchKnowledge} from '../src/knowledge.ts';

test('one WORLD story can be found through both listings only after the owner link is known',{skip},()=>inDatabase(async db=>{
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','AAPL','NASD','애플'),('US','NVDA','NASD','엔비디아');
    INSERT INTO research(id,market,title,summary,as_of,model_allowed) VALUES('SBH-TEST','WORLD','AAPL NVDA 공급망','애플과 엔비디아 공급망',now()-interval '1 day',true)`);
  await indexTick(null);
  const before=(await db.query('SELECT clock_timestamp() AS at')).rows[0].at;
  await db.query('SELECT pg_sleep(0.005)');
  await refreshOntology();
  for (const symbol of ['AAPL','NVDA']) {
    const query={symbol,query:'공급망',ownerLinks:true};
    assert.deepEqual((await searchKnowledge(query)).map(x=>x.ref),['news:SBH-TEST']);
    assert.equal((await searchKnowledge({...query,asOf:before})).length,0);
    assert.equal((await searchKnowledge({...query,ownerLinks:false})).length,0);
  }
}));
