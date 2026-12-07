import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { marketTape } from '../../src/market-tape.ts';

assert.match(process.argv[2], /^test_tape_[0-9a-f]{32}$/);
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES
    ('KR','005930','KOSPI','삼성전자'),('KR','035420','KOSPI','NAVER'),('US','AAPL','NASD','Apple')`);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) VALUES
    ('KR','005930','2026-12-02',200000),('KR','005930','2026-12-03',190000),('US','AAPL','2026-12-02',350),('US','AAPL','2026-12-03',346.85)`);
  // KOSPI: one snapshot after the 2026-12-03 close; Samsung trades on 12-04 at 9:10 KST.
  await db.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_day,daily_change_pct) VALUES
    ('KR','KOSPI','코스피',5241.55,'POINT','지수 조회','2026-12-03T07:00Z','2026-12-03',-5.01),
    ('KR','005930','삼성전자',195700,'KRW','체결','2026-12-04T00:10Z',NULL,NULL),
    ('US','AAPL','Apple',346.85,'USD','조회','2026-12-03T22:00Z',NULL,NULL)`);
  const tape = await marketTape(db, [{ market: 'KR', symbol: '035420', name: 'NAVER' }, { market: 'KR', symbol: '005930' }],
    new Date('2026-12-04T00:11Z'));
  const by = (s) => tape.items.find((i) => i.symbol === s);
  assert.deepEqual(tape.items.slice(0, 5).map((i) => i.symbol), ['KOSPI', 'KOSDAQ', 'NASDAQ', 'DOW', 'SP500']);
  assert.equal(by('KOSPI').price, 5241.55); assert.equal(by('KOSPI').changePct, -5.01);
  assert.equal(by('KOSDAQ').price, null);
  assert.equal(by('005930').changePct, 3); assert.equal(by('005930').held, true); assert.equal(by('005930').live, true);
  assert.equal(by('035420').held, true); assert.equal(by('035420').price, null);
  assert.equal(by('AAPL').changePct, -0.9, 'compared with the close before the quote day');
  assert.equal(by('AAPL').live, false);
  assert.deepEqual(tape.closes.KR, { day: '2026-12-03', rows: [
    { market: 'KR', symbol: 'KOSPI', kind: 'index', name: '코스피', day: '2026-12-03', close: 5241.55, changePct: -5.01 },
    { market: 'KR', symbol: '005930', kind: 'stock', name: '삼성전자', day: '2026-12-03', close: 190000, changePct: -5 },
  ] });
  assert.deepEqual(tape.closes.US.rows.map((r) => [r.symbol, r.close, r.changePct]), [['AAPL', 346.85, -0.9]]);
} finally {
  await db.end();
}
