import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {db,initDb} from '../../src/db.ts';
import {backfillStep,backfillTick,contiguousStart,coverage,historyTarget,reportProgress,saveIndexDays} from '../../src/history.ts';
import {saveHistory} from '../../src/market-data.ts';
import {chartPage} from '../../src/chart.ts';
import {axTool} from '../../src/ax-registry.ts';

assert.equal(process.env.APP_MODE,'paper');
assert.match(process.argv[2],/^test_history_[0-9a-f]{32}$/);
assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,process.argv[2]);
globalThis.fetch=async()=>{throw Error('History test requires an offline data feed');};

const iso=d=>d.toISOString().slice(0,10);
const ymd=d=>iso(d).replaceAll('-','');
/** Weekdays from `from` through `to` (ISO dates), oldest first. */
function weekdays(from,to) {
  const out=[], d=new Date(from+'T00:00:00Z');
  for(;iso(d)<=to;d.setUTCDate(d.getUTCDate()+1))if(d.getUTCDay()%6)out.push(iso(d));
  return out;
}
const price=(day,base)=>{const c=base+(Date.parse(day)/86_400_000%50);return {open:c-1,high:c+2,low:c-2,close:c};};
const listing={'005930':'2022-06-01','000660':'2010-01-04'};
const calls={daily:[],index:[]};
const source={
  async daily(market,symbol,exchange,asOf) {
    calls.daily.push(symbol+':'+asOf);
    if(symbol==='BROKEN')throw Error('simulated KIS error');
    const to=asOf.slice(0,4)+'-'+asOf.slice(4,6)+'-'+asOf.slice(6,8);
    return weekdays(listing[symbol],to).slice(-100).map(day=>({tradingDate:day.replaceAll('-',''),...price(day,70000),volume:10}));
  },
  async indexDaily(symbol,asOf) {
    calls.index.push(symbol+':'+asOf);
    const to=asOf.slice(0,4)+'-'+asOf.slice(4,6)+'-'+asOf.slice(6,8);
    return weekdays('2024-01-02',to).slice(-50).map(day=>({tradingDate:day.replaceAll('-',''),...price(day,2500),volume:null}));
  },
};

try {
  await initDb();
  await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES
    ('KR','005930','삼성전자','KOSPI'),('KR','000660','SK하이닉스','KOSPI'),('KR','BROKEN','오류 종목','KOSPI')`);
  await db.query(`INSERT INTO instrument_meta(market,symbol,market_cap_krw) VALUES('KR','000660',2e14),('KR','005930',4e14),('KR','BROKEN',1e15)`);
  // A Saturday in Seoul: both markets are closed, so the backfill may run.
  const now=new Date('2026-12-05T12:00:00+09:00');
  const target=historyTarget(now);
  assert.equal(target,'2021-12-05');

  // The rotating scan already stored a few recent days; the first backfill page starts below them.
  await db.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES('KR','005930','2026-12-04',70001,70004,69999,70002,5)`);
  let turns=0, result;
  while((result=await backfillTick(source,now))!==null && turns<400)turns++;
  assert.ok(turns<400,'backfill never finished');
  assert.ok(calls.index.length>=5);
  // Each index stopped at its first stored day (2024-01-02) because no older page came back.
  const cov=await coverage(null,now);
  for(const ix of cov.indices){assert.equal(ix.earliest,'2024-01-02',ix.symbol);assert.ok(ix.complete);}
  assert.deepEqual(cov.markets,[{market:'KR',instruments:3,covered:2,pct:66.6,failing:1}]);
  // The failing symbol is asked once and then waits six hours instead of blocking the others.
  assert.equal(calls.daily.filter(c=>c.startsWith('BROKEN')).length,1);
  assert.ok((await db.query("SELECT next_try>now() AS later FROM history_coverage WHERE symbol='BROKEN'")).rows[0].later);
  // Ticker-strip stocks go first; Samsung starts just below the day the scan already stored.
  assert.equal(calls.daily[0],'005930:20261203');
  const samsung=(await db.query(`SELECT count(*)::int AS n,min(day)::text AS first FROM daily_prices WHERE market='KR' AND symbol='005930'`)).rows[0];
  assert.deepEqual(samsung,{n:weekdays('2022-06-01','2026-12-04').length,first:'2022-06-01'});
  const hynix=(await db.query(`SELECT min(day)::text AS first FROM daily_prices WHERE symbol='000660'`)).rows[0];
  assert.ok(hynix.first<=target && hynix.first>'2021-06-01',hynix.first);
  // History backfill never moves the rotating scan.
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM instruments WHERE scanned_at IS NOT NULL`)).rows[0].n,0);
  // Nothing left to ask: complete rows are skipped.
  const before=calls.daily.length;
  assert.equal(await backfillStep(source,'KR',now),null);
  assert.equal(calls.daily.length,before);

  // A first visit starts below the newest gap-free run that reaches today, not below an isolated old page.
  const put=(symbol,days)=>db.query(`INSERT INTO daily_prices(market,symbol,day,close) SELECT 'KR',$1,d::date,100 FROM unnest($2::text[]) d`,[symbol,days]);
  await put('GAP',[...weekdays('2024-01-02','2024-03-01'),...weekdays('2026-11-20','2026-12-04')]);
  assert.equal(await contiguousStart(db,'KR','GAP','2026-12-05'),'2026-11-20');
  await put('OLD',weekdays('2024-01-02','2024-03-01'));
  assert.equal(await contiguousStart(db,'KR','OLD','2026-12-05'),null,'nothing recent: start from today');
  await put('RUN',weekdays('2025-01-02','2026-12-04'));
  assert.equal(await contiguousStart(db,'KR','RUN','2026-12-05'),'2025-01-02');
  // The scan never stores a candle of a session that is still trading (Monday 10:00 in Seoul).
  await saveHistory({market:'KR',symbol:'RUN'},[{tradingDate:'20261204',close:101,volume:1},{tradingDate:'20261207',close:102,volume:1}],new Date('2026-12-07T10:00:00+09:00'),false);
  assert.deepEqual((await db.query(`SELECT day::text,close::float8 FROM daily_prices WHERE symbol='RUN' AND day>='2026-12-04' ORDER BY day`)).rows,[{day:'2026-12-04',close:101}]);

  await reportProgress(now);await reportProgress(now);
  const events=(await db.query(`SELECT kind,title FROM app_events WHERE kind LIKE 'data.backfill.%' ORDER BY id`)).rows;
  assert.deepEqual(events,[{kind:'data.backfill.progress',title:'국내 과거 일봉 50% 채움'}]);
  assert.equal((await axTool('data_coverage').run({market:'KR'},{owner:true})).markets[0].covered,2);

  // Charts: a daily window the database already holds is served without a KIS call.
  const kisCalls=[];
  const feed={mode:'paper',async request(path,id,params){
    kisCalls.push(id+':'+params.FID_INPUT_DATE_2);
    const forming=params.FID_INPUT_DATE_2>='20261207'?[{stck_bsop_date:'20261207',stck_oprc:'70100',stck_hgpr:'70300',stck_lwpr:'70050',stck_clpr:'70200',acml_vol:'3'}]:[];
    return {body:{output2:[...forming,{stck_bsop_date:'20261204',stck_oprc:'70001',stck_hgpr:'70005',stck_lwpr:'69998',stck_clpr:'70003',acml_vol:'9'}]},more:false};
  }};
  const page=(before)=>chartPage('KR','005930',new URLSearchParams(before?{interval:'1d',before}:{interval:'1d'}),feed);
  mock.timers.enable({apis:['Date'],now});
  // The newest stored day was written by the test, i.e. after Friday's close: no request.
  await db.query(`UPDATE daily_prices SET stored_at=now() WHERE symbol='005930'`);
  assert.equal((await db.query(`SELECT 1 FROM price_revisions WHERE symbol='005930' AND day='2026-12-04'`)).rowCount,0,
    'an old daily cache row cannot prove a post-close fetch');
  const latest=await page();
  assert.equal(kisCalls.length,0);
  assert.equal(latest.bars.length,80);
  assert.equal(latest.bars.at(-1).at,'2026-12-04T00:00:00.000Z');
  assert.equal(latest.source,'저장한 KIS 봉');
  const older=await page(latest.nextBefore);
  assert.equal(kisCalls.length,0);
  assert.equal(older.bars.length,80);
  assert.ok(older.bars.at(-1).at<latest.bars[0].at);
  // A newest day captured during Friday's session is still forming: ask KIS once, then the stored copy is final.
  await db.query(`UPDATE daily_prices SET stored_at='2026-12-04T03:00:00Z' WHERE symbol='005930' AND day='2026-12-04'`);
  let refreshed=await page();
  for(let i=0;i<30 && refreshed.refreshAfterMs;i++){await delay(5);refreshed=await page();}
  assert.equal(kisCalls.length,1);
  assert.equal(refreshed.bars.at(-1).close,70003);
  const stored=(await db.query(`SELECT close::float8,stored_at>'2026-12-04T06:30:00Z' AS final FROM daily_prices WHERE symbol='005930' AND day='2026-12-04'`)).rows[0];
  assert.deepEqual(stored,{close:70003,final:true});
  assert.deepEqual((await db.query(`SELECT revision,source,open::float8,close::float8 FROM price_revisions
    WHERE market='KR' AND kind='stock' AND symbol='005930' AND day='2026-12-04'`)).rows,
    [{revision:1,source:'kis.chart',open:70001,close:70003}]);
  mock.timers.reset();
  // The in-memory page cache is gone after a restart, yet the stored copy keeps KIS quiet.
  // Of two stored versions of a day the newer one is served: an old chart copy never hides the settled close.
  await db.query(`INSERT INTO chart_bars(market,symbol,unit,at,open,high,low,close,volume,stored_at)
    VALUES('KR','005930','1d','2026-12-03T00:00:00Z',1,3,1,2,1,'2026-12-03T03:00:00Z')`);
  mock.timers.enable({apis:['Date'],now:new Date(+now+7*3600_000)});
  const restarted=await page();
  assert.equal(kisCalls.length,1);
  const dec3=(await db.query(`SELECT close::float8 FROM daily_prices WHERE symbol='005930' AND day='2026-12-03'`)).rows[0].close;
  assert.equal(restarted.bars.find(b=>b.at==='2026-12-03T00:00:00.000Z').close,dec3);
  // During a session the newest page is always asked for.
  mock.timers.reset();
  mock.timers.enable({apis:['Date'],now:new Date('2026-12-07T10:00:00+09:00')});
  let live=await page();
  for(let i=0;i<30 && live.refreshAfterMs;i++){await delay(5);live=await page();}
  assert.equal(kisCalls.length,2);
  // The forming Monday candle is shown but stored nowhere until the session has closed.
  assert.equal(live.bars.at(-1).at,'2026-12-07T00:00:00.000Z');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM daily_prices WHERE symbol='005930' AND day='2026-12-07'`)).rows[0].n,0);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM chart_bars WHERE symbol='005930' AND unit='1d' AND at='2026-12-07T00:00:00Z'`)).rows[0].n,0);
  assert.equal((await db.query(`SELECT 1 FROM price_revisions WHERE symbol='005930' AND day='2026-12-07'`)).rowCount,0);
  mock.timers.reset();

  // A stock and an index can share a ticker. Keep corrections, but not repeated polls.
  const item={market:'US',symbol:'DOW'};
  const priceBar=(open,close)=>[{tradingDate:'20261207',open,close,volume:1}];
  const beforeClose=new Date('2026-12-07T20:59:59Z'), first=new Date('2026-12-07T21:01:00Z');
  const corrected=new Date('2026-12-07T21:05:00Z'), later=new Date('2026-12-08T02:00:00Z');
  await saveIndexDays(db,'DOW',priceBar(30000,30090),beforeClose,first);
  const revisions=async()=> (await db.query(`SELECT kind,revision,adjustment,open::float8,close::float8,observed_at,session_close
    FROM price_revisions WHERE market='US' AND symbol='DOW' AND day='2026-12-07' ORDER BY kind,revision`)).rows;
  assert.deepEqual(await revisions(),[],'a fetch started before the close is ineligible');
  await saveHistory(item,priceBar(90,100),first,false);
  await saveIndexDays(db,'DOW',priceBar(30000,30100),first);
  await Promise.all([1,2].map(()=>saveHistory(item,priceBar(90,101),corrected,false)));
  await saveIndexDays(db,'DOW',priceBar(null,30101),corrected);
  await saveIndexDays(db,'DOW',priceBar(null,30101),later);
  await saveHistory(item,priceBar(90,100),later,false);
  const revision=(kind,revision,open,close,observed_at)=>({kind,revision,open,close,observed_at,
    session_close:new Date('2026-12-07T21:00:00Z'),adjustment:kind==='stock'?'adjusted':'index'});
  assert.deepEqual(await revisions(),[
    revision('index',1,30000,30100,first),revision('index',2,null,30101,corrected),
    revision('stock',1,90,100,first),revision('stock',2,90,101,corrected),revision('stock',3,90,100,later),
  ]);
  // A failure in the evaluation-only store must not roll back the chart/scanner cache.
  await db.query("ALTER TABLE price_revisions ADD CONSTRAINT simulated_outage CHECK(symbol <> 'OFFLINE')");
  await saveHistory({...item,symbol:'OFFLINE'},priceBar(90,100),first,false);
  assert.equal((await db.query("SELECT 1 FROM daily_prices WHERE symbol='OFFLINE' AND close=100")).rowCount,1);
  assert.equal((await db.query("SELECT 1 FROM price_revisions WHERE symbol='OFFLINE'")).rowCount,0);
} finally {mock.timers.reset();await db.end();}
