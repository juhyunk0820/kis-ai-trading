import assert from 'node:assert/strict';
import {db,initDb} from '../../src/db.ts';
import {marketSignalDay,scanSignals,signalScorecard} from '../../src/market-signals.ts';
import {axTool} from '../../src/ax-registry.ts';

assert.equal(process.env.APP_MODE,'paper');
assert.match(process.argv[2],/^test_msig_[0-9a-f]{32}$/);
assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,process.argv[2]);

// Weekdays ending on Friday 2026-12-04, oldest first.
const days=[];
for(const d=new Date('2026-12-04T00:00:00Z');days.length<320;d.setUTCDate(d.getUTCDate()-1))if(d.getUTCDay()%6)days.unshift(d.toISOString().slice(0,10));
let seed=7;
const rand=()=>((seed=(seed*16807)%2147483647)/2147483647);
function walk(start,lastDrop=false){
  let c=start;
  return days.map((day,i)=>{
    c=Math.max(1000,Math.round(c*(1+(rand()-0.5)*0.06)));
    if(lastDrop && i===days.length-1)c=Math.round(c*0.7);
    return {day,open:c,high:Math.round(c*1.01),low:Math.round(c*0.99),close:c,volume:1000+Math.round(rand()*4000)};
  });
}
const insert=(symbol,bars)=>db.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume,stored_at)
  SELECT 'KR',$1,day::date,open,high,low,close,volume,now() FROM jsonb_to_recordset($2) AS b(day text,open numeric,high numeric,low numeric,close numeric,volume numeric)`,
  [symbol,JSON.stringify(bars)]);

try {
  await initDb();
  await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES('KR','111111','가상전자','KOSPI'),('KR','222222','가상바이오','KOSDAQ'),('KR','333333','짧은종목','KOSPI')`);
  await db.query(`INSERT INTO instrument_meta(market,symbol,market_cap_krw) VALUES('KR','111111',5e14),('KR','222222',1e12)`);
  await insert('111111',walk(70000));
  await insert('222222',walk(30000,true));
  await insert('333333',walk(5000).slice(-40));
  for(const symbol of ['KOSPI','KOSDAQ'])await db.query(`INSERT INTO index_daily(symbol,day,close) SELECT $1,day::date,2500+n FROM unnest($2::text[]) WITH ORDINALITY AS t(day,n)`,[symbol,days]);
  await db.query(`INSERT INTO valuations(as_of,holdings) VALUES(now(),$1)`,[JSON.stringify([{market:'KR',symbol:'222222',quantity:10}])]);
  const now=new Date('2026-12-05T12:00:00+09:00');

  const first=await scanSignals('KR',now);
  // The 40-day instrument lacks the 60-day warm-up and is not scanned.
  assert.equal(first.scanned,2);
  assert.ok(first.fresh.some((f)=>f.symbol==='222222' && f.kind==='breakdown20'));
  const rows=(await db.query(`SELECT count(*)::int AS n,count(ret5)::int AS n5,count(bench5)::int AS b5 FROM market_signals`)).rows[0];
  assert.ok(rows.n>20,JSON.stringify(rows));
  assert.ok(rows.n5>0 && rows.b5===rows.n5,JSON.stringify(rows));
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM market_signals WHERE day='2026-12-04' AND ret1 IS NOT NULL`)).rows[0].n,0);
  // Nothing changed: nothing to rescan.
  assert.equal((await scanSignals('KR',now)).scanned,0);
  // A corrected bar is rescanned, and its alert is not repeated.
  await db.query(`UPDATE daily_prices SET stored_at=now()+interval '1 minute' WHERE symbol='111111' AND day='2026-12-04'`);
  const again=await scanSignals('KR',now);
  assert.equal(again.scanned,1);assert.deepEqual(again.fresh,[]);
  await db.query(`UPDATE daily_prices SET stored_at=now()+interval '2 minutes' WHERE symbol='222222' AND day='2026-12-04'`);
  assert.deepEqual((await scanSignals('KR',now)).fresh,[]);
  const alerts=(await db.query(`SELECT title,subject FROM app_events WHERE kind='signal.holding'`)).rows;
  assert.deepEqual(alerts,[{title:'보유 종목 가상바이오: 20일 신저가 이탈',subject:'stock:KR:222222'}]);

  const day=await marketSignalDay('KR',{},now);
  assert.equal(day.day,'2026-12-04');
  assert.equal(day.items[0].symbol,'222222');assert.equal(day.items[0].held,true);
  assert.equal(day.counts.breakdown20>=1,true);
  assert.equal(day.items[0].checks[0].refLabel,'직전 20일 최저가');
  const onlyBreakouts=await marketSignalDay('KR',{kind:'breakout20'},now);
  assert.ok(onlyBreakouts.items.every((x)=>x.kind==='breakout20'));

  const card=await signalScorecard('KR','5y',now);
  assert.equal(card.kinds.length,8);
  const total=card.kinds.reduce((a,k)=>a+k.count,0);
  assert.equal(total,rows.n);
  assert.ok(card.kinds.every((k)=>typeof k.verdict==='string' && k.verdict.length>5));
  const recent=await signalScorecard('KR','3m',now);
  assert.ok(recent.kinds.reduce((a,k)=>a+k.count,0)<total);
  const tool=await axTool('signal_scorecard').run({market:'KR'},{owner:true});
  assert.equal(tool.period,'1y');
  const list=await axTool('market_signals').run({market:'KR'},{owner:true});
  assert.match(list.items[0].evidence,/직전 20일 최저가/);
} finally {await db.end();}
