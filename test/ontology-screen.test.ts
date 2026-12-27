import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planSession} from '../src/strategy.ts';
import {readScreen,screenItems} from '../src/ontology-screen.ts';

test('selected rank follows final scoring order and filters remain distinct',()=>{
  assert.deepEqual(screenItems({A:'순위 밖',B:'위험 제한',C:'순위 밖'},[{symbol:'C'},{symbol:'A'}]),[
    {symbol:'A',reason:'심사 진입',rank:2},{symbol:'B',reason:'위험 제한'},{symbol:'C',reason:'심사 진입',rank:1}]);
});

test('preopen waiting screens retain filter reasons and repeated waits with no calls or orders',{skip},()=>inDatabase(async db=>{
  await db.query(`UPDATE strategy_revisions SET settings=settings||'{"limit":1,"minVolume":5}'::jsonb WHERE market='US';
    INSERT INTO instruments(market,symbol,name,exchange)
      SELECT 'US',s,s,'NASD' FROM unnest(ARRAY['AAA','BBB','CCC','DDD']) s;
    INSERT INTO daily_prices(market,symbol,day,close,volume)
      SELECT 'US',s,d,CASE WHEN d='2026-12-02' OR s='BBB' THEN 10 ELSE 11 END,
        CASE WHEN s='CCC' THEN 1 ELSE 6 END FROM unnest(ARRAY['AAA','BBB','CCC']) s,
        unnest(ARRAY['2026-12-02'::date,'2026-12-03'::date]) d`);
  const run=()=>planSession({model:'mock',apiKey:'mock'},'US','2026-12-04',async()=>{throw Error('unexpected request')});
  await run();await run();
  const r=await readScreen(db,'US','2026-12-04');
  assert.equal(r?.stage,'waiting');
  assert.equal(r?.attempts,2);
  assert.deepEqual(r?.counts,{'심사 진입':1,'순위 밖':1,'거래량':1,'일봉 부족':1});
  assert.equal((await db.query('SELECT * FROM ontology_screens')).rowCount,1);
  assert.equal((await db.query('SELECT * FROM orders')).rowCount,0);
  assert.equal((await db.query('SELECT * FROM ai_calls')).rowCount,0);
  await db.query('DROP TABLE ontology_screens');
  const after=await run();
  assert.ok(after&&'waiting' in after&&after.waiting);
}));
