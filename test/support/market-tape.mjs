import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { marketTape } from '../../src/market-tape.ts';
import { marketOverview } from '../../src/market-overview.ts';

assert.match(process.argv[2], /^test_tape_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES
    ('KR','005930','KOSPI','삼성전자'),('KR','035420','KOSPI','NAVER'),('US','AAPL','NASD','Apple')`);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) VALUES
    ('KR','005930','2026-12-02',200000),('KR','005930','2026-12-03',190000),('US','AAPL','2026-12-02',350),('US','AAPL','2026-12-03',346.85)`);
  // KOSPI: one snapshot after the 2026-12-03 close; Samsung trades on 12-04 at 9:10 KST.
  await db.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_day,daily_change_pct,source_time) VALUES
    ('KR','KOSPI','코스피',5241.55,'POINT','지수 조회','2026-12-03T07:00Z','2026-12-03',-5.01,NULL),
    ('KR','005930','삼성전자',195700,'KRW','체결','2026-12-04T00:10Z',NULL,NULL,'2026-12-04T00:09:59Z'),
    ('US','AAPL','Apple',346.85,'USD','조회','2026-12-03T22:00Z',NULL,NULL,NULL)`);
  const tape = await marketTape(db, [{ market: 'KR', symbol: '035420', name: 'NAVER' }, { market: 'KR', symbol: '005930' }],
    new Date('2026-12-04T00:11Z'));
  const by = (s) => tape.items.find((i) => i.symbol === s);
  assert.deepEqual(tape.items.slice(0, 5).map((i) => i.symbol), ['KOSPI', 'KOSDAQ', 'NASDAQ', 'DOW', 'SP500']);
  assert.equal(by('KOSPI').price, 5241.55); assert.equal(by('KOSPI').changePct, -5.01);
  assert.equal(by('KOSDAQ').price, null);
  assert.equal(by('KOSDAQ').statusLabel, '수신 대기');
  assert.equal(by('005930').changePct, 3); assert.equal(by('005930').held, true); assert.equal(by('005930').live, true);
  assert.equal(by('035420').held, true); assert.equal(by('035420').price, null);
  assert.equal(by('AAPL').changePct, -0.9, 'compared with the close before the quote day');
  assert.equal(by('AAPL').live, false);
  assert.deepEqual(tape.closes.KR, { day: '2026-12-03', rows: [
    { market: 'KR', symbol: 'KOSPI', kind: 'index', name: '코스피', day: '2026-12-03', close: 5241.55, changePct: -5.01 },
    { market: 'KR', symbol: '005930', kind: 'stock', name: '삼성전자', day: '2026-12-03', close: 190000, changePct: -5 },
  ] });
  assert.deepEqual(tape.closes.US.rows.map((r) => [r.symbol, r.close, r.changePct]), [['AAPL', 346.85, -0.9]]);

  // A delayed prior-day snapshot and a streamed tick may share a receive time.
  await db.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,tick_no,source_day,daily_change_pct) VALUES
    ('KR','KOSPI','코스피',5241.55,'POINT','지수 조회','2026-12-04T00:10Z',0,'2026-12-03',-5.01),
    ('KR','KOSPI','코스피',5255,'POINT','지수 구독','2026-12-04T00:10Z',1,NULL,NULL),
    ('KR','KOSDAQ','코스닥',801,'POINT','지수 조회','2026-12-04T00:10Z',0,'2026-12-03',NULL)`);
  const updated = await marketTape(db, [], new Date('2026-12-04T00:11Z'));
  assert.equal(updated.items[0].price, 5255);
  assert.equal(updated.items[0].live, false);
  assert.equal(updated.items[0].statusLabel, '구독 · 시각 미확인');
  assert.equal(updated.items[0].changePct, null);
  assert.equal(updated.items[1].live, false);
  assert.deepEqual(updated.closes.KR.rows.slice(0,2).map(i => [i.symbol, i.close, i.changePct]),
    [['KOSPI',5241.55,-5.01],['KOSDAQ',801,null]]);

  // A same-day index snapshot and an actual stream tick both carry their own day and change.
  // Neither may replace the previous session's verified close.
  await db.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,tick_no,source_day,daily_change_pct,source_time) VALUES
    ('KR','KOSPI','코스피',5260,'POINT','지수 조회 · 20261204','2026-12-04T00:12Z',0,'2026-12-04',0.35,NULL),
    ('KR','KOSPI','코스피',5261,'POINT','지수 구독','2026-12-04T00:12Z',1,'2026-12-04',0.37,'2026-12-04T00:12Z'),
    ('KR','KOSDAQ','코스닥',810,'POINT','지수 조회 · 20261204','2026-12-04T00:12Z',0,'2026-12-04',1.12,NULL)`);
  const current = await marketTape(db, [], new Date('2026-12-04T00:13Z'));
  assert.deepEqual(current.items.slice(0,2).map(i => [i.price,i.changePct,i.sourceDay,i.live]),
    [[5261,0.37,'2026-12-04',true],[810,1.12,'2026-12-04',false]]);
  assert.deepEqual(current.closes.KR, updated.closes.KR);

  // A missing prior trading day is not a zero move and not a two-day comparison.
  await db.query("INSERT INTO daily_prices(market,symbol,day,close) VALUES ('KR','000660','2026-12-02',100)");
  await db.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of) VALUES
    ('KR','000660','SK하이닉스',120,'KRW','최근 조회','2026-12-04T00:14Z')`);
  const gap = await marketTape(db, [], new Date('2026-12-04T00:15Z'));
  assert.equal(gap.items.find(i => i.symbol==='000660').changePct,null);

  // Overview: only instruments whose newest close is the market's newest day are measured.
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('KR','111111','KOSDAQ','신고가 회사'),('KR','222222','KOSDAQ','지난 자료 회사')`);
  await db.query(`INSERT INTO instrument_meta(market,symbol,sector_large,market_cap_krw) VALUES
    ('KR','005930','0013',4.7e14),('KR','111111','0013',1e12)`);
  await db.query(`INSERT INTO sector_codes(division,code,name) VALUES('0','0013','전기·전자'),('1','0013','IT 하드웨어')`);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
    SELECT 'KR','111111',('2026-12-03'::date - g),CASE WHEN g=0 THEN 150 ELSE 100 END,1000 FROM generate_series(0,64) g`);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close,volume) VALUES('KR','222222','2026-11-20',10,1),('KR','222222','2026-11-19',9,1)`);
  const o = await marketOverview(db, 'KR');
  assert.equal(o.day, '2026-12-03');
  assert.deepEqual(o.coverage, { measured: 2, total: 4 });
  assert.deepEqual(o.highs.high.map((s) => s.symbol), ['111111']);
  assert.deepEqual(o.heatmap.map((s) => s.symbol), ['005930', '111111']);
  assert.deepEqual(o.contribution.KOSDAQ.up.map((s) => s.symbol), ['111111']);
  assert.deepEqual(o.sectors, [], 'one company per exchange sector is not a ranking');
  // Cache the market snapshot but join holdings again on every request.
  await db.query("UPDATE instruments SET exchange='KOSPI' WHERE symbol='111111'");
  assert.deepEqual(await marketOverview(db, 'KR'), o, 'exchange change waits for cache refresh');
  const fresh = await marketOverview(db, 'KR', 0);
  assert.equal(fresh.sectors.length, 1);
  assert.deepEqual(fresh.sectors[0].held, []);
  await db.query(`INSERT INTO valuations(as_of,holdings) VALUES(now(),'[{"market":"KR","symbol":"005930","name":"삼성전자"}]')`);
  const afterFill = await marketOverview(db, 'KR');
  assert.equal(afterFill.heatmap, fresh.heatmap);
  assert.deepEqual(afterFill.sectors[0].held, ['삼성전자']);
} finally {
  await db.end();
}
