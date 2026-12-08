import assert from 'node:assert/strict';
import {db,initDb} from '../../src/db.ts';
import {listRecommended,recommendTick,runRecommendations} from '../../src/recommend.ts';
import {listStrategies} from '../../src/strategy-lab.ts';
import {axTool} from '../../src/ax-registry.ts';

assert.equal(process.env.APP_MODE,'paper');
assert.match(process.argv[2],/^test_rec_[0-9a-f]{32}$/);
assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,process.argv[2]);

const days=[];
for(const d=new Date('2026-12-04T00:00:00Z');days.length<800;d.setUTCDate(d.getUTCDate()-1))if(d.getUTCDay()%6)days.unshift(d.toISOString().slice(0,10));
try {
  await initDb();
  for(let n=0;n<32;n++){
    const symbol=String(100000+n);
    await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES('KR',$1,$2,'KOSPI')`,[symbol,'종목'+n]);
    await db.query(`INSERT INTO instrument_meta(market,symbol,market_cap_krw) VALUES('KR',$1,$2)`,[symbol,1e12*(40-n)]);
    const bars=days.map((day,i)=>{const k=i+n*3;const c=Math.round(10000*Math.pow(1.08,Math.floor(k/40))*Math.pow(0.75,Math.floor(k/200))*(1+0.004*Math.sin(k)));
      return {day,open:c,high:Math.round(c*1.01),low:Math.round(c*0.99),close:c,volume:1000+(i%5)*200};});
    await db.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) SELECT 'KR',$1,day::date,open,high,low,close,volume
      FROM jsonb_to_recordset($2) AS b(day text,open numeric,high numeric,low numeric,close numeric,volume numeric)`,[symbol,JSON.stringify(bars)]);
  }
  // Too short for the 3-year rule: the KOSDAQ basket waits for data.
  await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES('KR','200000','짧은코스닥','KOSDAQ')`);
  const now=new Date('2026-12-05T12:00:00+09:00');
  const pass=(strategy)=>({passed:true,ratio:{strategy,hold:0.5},train:{returnPct:12},validate:{returnPct:8},hold:{validate:{returnPct:3}},trades:60});
  const fail={passed:false,ratio:{strategy:0,hold:0.5}};
  const fake=(winners,since=()=>null)=>({basket:(series,rules)=>{
    const key=JSON.stringify(rules.entry)+rules.maxHoldDays;
    for(const [k,v] of winners)if(key===k)return v;
    return fail;
  },since});
  const breakoutShort=JSON.stringify({all:[{left:{ind:'close'},op:'>',right:{ind:'highest',period:20}}]})+10;
  const goldenTrendLong=JSON.stringify({all:[{left:{ind:'sma',period:20},op:'crossAbove',right:{ind:'sma',period:60}},{left:{ind:'close'},op:'>',right:{ind:'sma',period:60}}]})+40;

  const first=await runRecommendations('KR',now,db,fake([[breakoutShort,pass(2)],[goldenTrendLong,pass(1.5)]]));
  assert.deepEqual(first.promoted,['KOSPI50:breakout20:none:short','KOSPI50:golden_cross:trend:long']);
  assert.deepEqual(first.waiting,[{id:'KOSDAQ30',label:'코스닥 대형 30',ready:0,need:20}]);
  assert.deepEqual(first.baskets,[{id:'KOSPI50',label:'코스피 대형 50',symbols:32,tested:40,passed:2}]);
  let list=await listRecommended('KR');
  assert.equal(list.active.length,2);
  assert.equal(list.active[0].name.startsWith('[추천] '),true);
  const golden=list.active.find((r)=>r.combo.kind==='golden_cross');
  assert.equal((await db.query('SELECT source FROM strategies WHERE id=$1',[golden.strategyId])).rows[0].source,'ai');
  await db.query(`UPDATE strategies SET status='signal' WHERE id=$1`,[golden.strategyId]);
  // Promotion happened "a while ago" so since-promotion numbers exist.
  await db.query(`UPDATE recommended_strategies SET promoted_at='2026-09-01'`);

  // Week 2: breakout fails once (kept), golden still passes but lags holding since promotion (demoted, its signals paused).
  const lag=(series,rules,since)=>rules.maxHoldDays===40?{since,trades:12,winRatePct:40,returnPct:-2,holdPct:6}:{since,trades:3,winRatePct:60,returnPct:1,holdPct:1};
  const second=await runRecommendations('KR',now,db,fake([[goldenTrendLong,pass(1.5)]],lag));
  assert.deepEqual(second.demoted,['KOSPI50:golden_cross:trend:long']);
  assert.deepEqual(second.promoted,[]);
  list=await listRecommended('KR');
  assert.equal(list.active.length,1);assert.equal(list.active[0].fails,1);
  assert.equal(list.active[0].since.trades,3);
  assert.match(list.demoted[0].demoteReason,/단순 보유보다 5%p/);
  assert.equal((await db.query('SELECT status FROM strategies WHERE id=$1',[golden.strategyId])).rows[0].status,'paused');
  // 보관함 shows both as 추천; the demoted one says not to use it, the active one says to switch it on.
  const cards=await listStrategies(db);
  const card=(id)=>cards.find((x)=>x.id===String(id));
  assert.equal(card(golden.strategyId).kind,'recommended');assert.equal(card(golden.strategyId).recommend.status,'demoted');
  assert.equal(card(golden.strategyId).next.action,'drop');assert.match(card(golden.strategyId).next.text,/추천에서 내려갔습니다/);
  const kept=card(list.active[0].strategyId);
  assert.equal(kept.recommend.basket,'코스피 대형 50');assert.ok('validatePct' in kept.recommend);assert.equal(kept.next.action,'signal');

  // Running the test again in the same week refreshes results but does not count a second failing week.
  const again=await runRecommendations('KR',now,db,fake([[goldenTrendLong,pass(1.5)]]));
  assert.deepEqual(again.demoted,[]);
  assert.equal((await listRecommended('KR')).active[0].fails,1);
  await db.query(`UPDATE recommended_strategies SET fail_week='2026-W48' WHERE fail_week IS NOT NULL`);

  // Week 3: breakout fails twice in a row (demoted); golden passes but waits 8 weeks before it can return.
  const third=await runRecommendations('KR',now,db,fake([[goldenTrendLong,pass(1.5)]]));
  assert.deepEqual(third.demoted,['KOSPI50:breakout20:none:short']);
  assert.deepEqual(third.promoted,[]);

  // An owner edit of a recommended strategy's rules detaches it: no judgement or pause for rules the tests no longer describe.
  await db.query(`UPDATE recommended_strategies SET status='active',demoted_at=NULL,demote_reason=NULL WHERE strategy_id=$1`,[golden.strategyId]);
  await db.query(`UPDATE strategies SET status='signal' WHERE id=$1`,[golden.strategyId]);
  await db.query(`INSERT INTO strategy_versions(strategy_id,version,prompt,rules)
    SELECT strategy_id,2,prompt,jsonb_set(rules,'{maxHoldDays}','30') FROM strategy_versions WHERE strategy_id=$1 AND version=1`,[golden.strategyId]);
  const edited=await runRecommendations('KR',now,db,fake([]));
  assert.deepEqual(edited.demoted,['KOSPI50:golden_cross:trend:long']);
  assert.match((await listRecommended('KR')).demoted.find((r)=>r.strategyId===golden.strategyId).demoteReason,/오너가 규칙을 고쳐/);
  assert.equal((await db.query('SELECT status FROM strategies WHERE id=$1',[golden.strategyId])).rows[0].status,'signal');
  const events=(await db.query(`SELECT kind,title FROM app_events WHERE kind LIKE 'strategy.%' ORDER BY id`)).rows.map((e)=>e.kind);
  assert.deepEqual(events.filter((k)=>k==='strategy.recommended').length,2);
  assert.deepEqual(events.filter((k)=>k==='strategy.demoted').length,2);

  // The weekly tick sees this week's run and does nothing.
  const runs=(await db.query('SELECT count(*)::int AS n FROM recommend_runs WHERE market=\'KR\'')).rows[0].n;
  await recommendTick(now);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM recommend_runs WHERE market=\'KR\'')).rows[0].n,runs);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM recommend_runs WHERE market='US'")).rows[0].n,1);

  // The real tester runs every combination on the basket.
  const real=await runRecommendations('KR',now);
  assert.equal(real.baskets[0].tested,40);
  const tool=await axTool('recommended_strategies').run({market:'KR'},{owner:true});
  assert.equal(tool.lastRun,'2026-12-04');
  assert.ok(Array.isArray(tool.demoted) && tool.demoted.length===2);
} finally {await db.end();}
