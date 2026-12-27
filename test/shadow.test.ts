import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seedShadow} from './support/shadow-fixture.ts';
import {shadowApi,timeSplit} from '../src/shadow.ts';

test('review and holdout are chronological, separate by exchange and exclude missing originals',()=>{
 const samples=['01','02','03'].map(day=>({day,market:'US' as const,available:true}));
 assert.equal(timeSplit(samples,'US','02'),'review');
 assert.equal(timeSplit(samples,'US','03'),'holdout');
 assert.equal(timeSplit(samples,'KR','03'),'pending');
});
test('verified US and KR pairs are isolated, revision bound and idempotent',{skip},()=>inDatabase(async c=>{
 for(const market of ['US','KR'] as const)for(const day of ['08','09','10'])await seedShadow(c,market,'2026-12-'+day);
 const scan=await shadowApi('GET',{});
 assert('items' in scan&&scan.items);
 assert.equal(scan.items.filter(i=>i.available&&i.split==='holdout').length,2);
 for(const {marker,revision} of scan.items){
   await assert.rejects(shadowApi('POST',{marker,revision,items:[]}));
   await assert.rejects(shadowApi('POST',{marker,revision:'stale'}));
   const result=await shadowApi('POST',{marker,revision});
   assert('id' in result);
   assert.equal(result.orders,0);
   assert.equal(result.rows.length,1);
   assert.equal(result.rows[0].before,'buy');
   assert(result.rows[0].extra>=1);
   assert.equal(result.rows[0].levels.length,3);
   const again=await shadowApi('POST',{marker,revision});
   assert('id' in again&&result.id===again.id);
 }
 assert.equal((await c.query('SELECT * FROM shadow_pairs')).rowCount,6);
 assert.equal((await c.query('SELECT * FROM ai_calls')).rowCount,6);
 for(const table of ['candidates','chat_actions','orders','reports'])assert.equal((await c.query('SELECT * FROM '+table)).rowCount,0);
 await c.query('UPDATE research SET model_allowed=false');
 assert('items' in scan);
 const {marker,revision}=scan.items[0];
 await assert.rejects(shadowApi('POST',{marker,revision}));
}));
