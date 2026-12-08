import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { computeBreadth, marketTemperature } from '../../src/market-temperature.ts';
import { axTool } from '../../src/ax-registry.ts';

assert.match(process.argv[2], /^test_temp_[0-9a-f]{32}$/);
try {
  await initDb();
  // 30 stocks over 300 weekdays: sideways, then the last 15 days every stock falls 2% a day.
  const now = new Date('2026-12-07T12:00:00Z');
  const days = [];
  for (let d = new Date(+now - 86400000); days.length < 300; d = new Date(+d - 86400000)) if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  const rows = [];
  for (let s = 0; s < 30; s++) {
    let p = 100 + s;
    for (const [i, day] of days.entries()) {
      p = i >= 285 ? p * 0.98 : p * (1 + ((i + s) % 2 ? 0.01 : -0.01));
      rows.push(['KR', 'S' + s, day, p]);
    }
  }
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) SELECT m,s,d::date,c FROM unnest($1::text[],$2::text[],$3::text[],$4::numeric[]) AS t(m,s,d,c)`,
    [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3])]);
  let k = 2500;
  await db.query(`INSERT INTO index_daily(symbol,day,close) SELECT 'KOSPI',d::date,c FROM unnest($1::text[],$2::numeric[]) AS t(d,c)`,
    [days, days.map((_, i) => (k = i >= 285 ? k * 0.97 : k * (1 + (i % 2 ? 0.003 : -0.003))))]);
  const n = await computeBreadth('KR', now);
  assert.ok(n > 250, 'breadth days ' + n);
  const last = (await db.query(`SELECT * FROM market_breadth WHERE market='KR' ORDER BY day DESC LIMIT 1`)).rows[0];
  assert.deepEqual([last.measured, last.up, last.down, last.base60, last.above20, last.lows], [30, 0, 30, 30, 0, 30]);
  // Recomputing is idempotent.
  await computeBreadth('KR', now);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM market_breadth WHERE market='KR' AND day=$1`, [days.at(-1)])).rows[0].n, 1);
  const t = await marketTemperature('KR');
  assert.equal(t.day, days.at(-1));
  assert.ok(t.score <= 20, 'score ' + t.score); assert.match(t.label, /공포/);
  assert.equal(t.components.length, 6);
  assert.match(t.components.find((c) => c.key === 'above20').text, /0%가 20일 평균 위/);
  assert.ok(t.history.length > 50 && t.history.length <= 120);
  assert.equal((await axTool('market_temperature').run({ market: 'KR' }, { owner: false })).index, 'KOSPI');
  const us = await marketTemperature('US');
  assert.equal(us.score, null); assert.equal(us.components.length, 0);
} finally {
  await db.end();
}
