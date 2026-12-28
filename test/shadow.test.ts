import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seedShadow} from './support/shadow-fixture.ts';
import {shadowApi} from '../src/shadow.ts';
import {autoCohorts,cohortApi,fixedSplits} from '../src/comparison-cohorts.ts';
import {transaction} from '../src/db.ts';
import {bindScope} from '../src/ontology.ts';

test('개별 재생은 시장과 날짜가 유효한 장전 회차로만 요청한다',async()=>{
 for(const marker of ['plan-US-2026-02-30','plan-FX-2026-01-01','',null]){
   await assert.rejects(shadowApi('GET',{marker}),/장전 회차/);
   await assert.rejects(shadowApi('POST',{marker,revision:'invalid'}),/장전 회차/);
 }
});
test('verified US and KR pairs are isolated, revision bound and idempotent',{skip},()=>inDatabase(async c=>{
 for(const market of ['US','KR'] as const)for(const day of ['08','09','10'])await seedShadow(c,market,'2026-12-'+day);
 const clock=new Date('2026-12-24T23:00Z');
 const manual=await cohortApi(c,'POST',null,{market:'US',from:'2026-12-08',to:'2026-12-10'},clock);
 assert.equal(manual.status,200);
 const scan=await shadowApi('GET',{});
 assert('items' in scan&&scan.items);
 assert.equal(scan.items.filter(i=>i.available&&i.split==='pending').length,6);
 for(const {marker,revision} of scan.items){
   await assert.rejects(shadowApi('POST',{marker,revision,items:[]}));
   await assert.rejects(shadowApi('POST',{marker,revision:'stale'}));
   const result=await shadowApi('POST',{marker,revision});
   assert('id' in result);
   assert.equal(result.split,'pending');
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
 const scope=await bindScope(c);
 await c.query(`INSERT INTO worker_state(key,value,updated_at) VALUES
   ('plan-KR-2026-11-23','{}','2026-11-23'),('plan-US-2026-11-23','{}','2026-11-23')`);
 await transaction(tx=>autoCohorts(tx,scope,clock));
 const fixed=await fixedSplits(c,scope);
 assert.equal(fixed.size,40);
 assert.equal(fixed.get('plan-KR-2026-12-10')?.split,'holdout');
 assert.equal(fixed.get('plan-US-2026-12-10')?.split,'review');
 const frozen=await shadowApi('GET',{});
 assert('items' in frozen&&frozen.items);
 for(const row of frozen.items){
   assert.equal(row.available,row.day!=='2026-11-23',row.reason);
   assert.equal(row.split,fixed.get(row.marker)?.split);
 }
 const {marker,revision}=scan.items[0];
 const original=await shadowApi('POST',{marker,revision});
 assert('id' in original);
 assert.equal(original.split,fixed.get(marker)?.split);
 const saved=(await c.query('SELECT sample_digest FROM shadow_pairs WHERE id=$1',[original.id])).rows[0];
 assert.equal(saved.sample_digest,fixed.get(marker)?.digest);

 // An older individual pair remains addressable even outside the latest 40.
 await c.query(`INSERT INTO worker_state(key,value,updated_at)
   SELECT 'plan-KR-'||(date '2026-12-10'+n)::text,'{}',now() FROM generate_series(1,40) AS n`);
 const recent=await shadowApi('GET',{});
 assert('items' in recent&&recent.items?.length===40&&!recent.items.some(i=>i.marker===marker));
 const detail=await shadowApi('GET',{marker});
 assert('items' in detail&&detail.items?.length===1&&detail.items[0].revision===revision);
 assert.equal(detail.items[0].split,original.split);
 const replay=await shadowApi('POST',{marker,revision});
 assert('id' in replay&&replay.id===original.id);
 const late=await seedShadow(c,'US','2026-12-11');
 const missed=await shadowApi('GET',{marker:late.marker});
 assert('items' in missed&&missed.items&&missed.items[0].available===false);
 assert.match(missed.items[0].reason,/집단 고정 당시 원본 미확인/);
 await assert.rejects(shadowApi('POST',{marker:late.marker,revision:missed.items[0].revision}));
 await c.query('UPDATE research SET model_allowed=false');
 const revoked=await shadowApi('GET',{marker});
 assert('items' in revoked&&revoked.items&&revoked.items[0].available===false);
 assert.equal(revoked.items[0].split,original.split);
 await assert.rejects(shadowApi('POST',{marker,revision}));
 assert.equal((await c.query('SELECT * FROM shadow_pairs')).rowCount,7);
}));
