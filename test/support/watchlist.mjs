import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { lastClosedSession } from '../../src/market-calendar.ts';
import { scanItems } from '../../src/market-data.ts';
import { changeWatchlist, checkWatchAlerts, listWatchlist, WatchError } from '../../src/watchlist.ts';
import { axAction, axTool } from '../../src/ax-registry.ts';

assert.match(process.argv[2], /^test_watch_[0-9a-f]{32}$/);
const refused = async (p, status, pattern) => {
  await assert.rejects(p, (e) => e instanceof WatchError && e.status === status && pattern.test(e.message));
};
try {
  await initDb();
  const now = new Date('2026-12-08T12:00:00Z');
  const day = lastClosedSession('KR', now).date;
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('KR','005930','KOSPI','삼성전자'),('KR','000660','KOSPI','SK하이닉스'),('KR','000020','KOSPI','동화약품')`);
  // 25 weekdays up to the last closed session: 100 flat, then 110 on that session (+10%).
  const days = [];
  for (let d = new Date(day + 'T00:00:00Z'); days.length < 25; d = new Date(+d - 86400000)) if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  assert.equal(days.at(-1), day);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) SELECT 'KR','005930',d::date,CASE WHEN d=$2 THEN 110 ELSE 100 END FROM unnest($1::text[]) d`, [days, day]);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) SELECT 'KR','000660',d::date,50 FROM unnest($1::text[]) d WHERE d<$2`, [days, day]);
  await db.query(`INSERT INTO market_signals(market,symbol,kind,side,day,close) VALUES('KR','005930','breakout20','buy',$1,110)`, [day]);

  await refused(changeWatchlist({ action: 'add', market: 'KR', symbol: '12' }), 400, /종목 코드/);
  await refused(changeWatchlist({ action: 'add', market: 'KR', symbol: '999999' }), 404, /찾을 수 없습니다/);
  await refused(changeWatchlist({ action: 'alert', market: 'KR', symbol: '005930', kind: 'price_above', value: 105 }), 404, /먼저 관심종목/);
  assert.equal((await changeWatchlist({ action: 'add', market: 'KR', symbol: '005930', note: '반도체' })).name, '삼성전자');
  await changeWatchlist({ action: 'add', market: 'KR', symbol: '000660' });
  await changeWatchlist({ action: 'add', market: 'KR', symbol: '005930' });   // again: kept once, note kept
  await refused(changeWatchlist({ action: 'alert', market: 'KR', symbol: '005930', kind: 'change_up', value: 80 }), 400, /50% 이하/);
  await refused(changeWatchlist({ action: 'alert', market: 'KR', symbol: '005930', kind: 'nope', value: 1 }), 400, /알림 종류/);
  const ids = {};
  for (const [kind, value] of [['price_above', 105], ['price_below', 50], ['change_up', 5], ['change_down', 5], ['signal', null]])
    ids[kind] = (await changeWatchlist({ action: 'alert', market: 'KR', symbol: '005930', kind, value })).id;
  ids.late = (await changeWatchlist({ action: 'alert', market: 'KR', symbol: '000660', kind: 'price_above', value: 1 })).id;

  // Watched instruments are scanned and backfilled first.
  assert.equal((await scanItems('KR', 1))[0].symbol, '000660');

  const first = await checkWatchAlerts('KR', now);
  assert.equal(first.day, day);
  assert.deepEqual(first.fired.map((f) => f.kind).sort(), ['change_up', 'price_above', 'signal']);
  assert.match(first.fired.find((f) => f.kind === 'signal').detail, /20일 신고가|돌파/);
  assert.equal((await checkWatchAlerts('KR', now)).fired.length, 0, 'once per session');
  const events = (await db.query(`SELECT title,body,subject FROM app_events WHERE kind='watch.alert' ORDER BY id`)).rows;
  assert.equal(events.length, 3);
  assert.ok(events.every((e) => e.subject === 'stock:KR:005930' && e.title.startsWith('관심종목 삼성전자')));
  assert.match(events.find((e) => /종가 110/.test(e.title)).body, /목표가 알림이라 이번에 꺼졌습니다/);

  // A bar stored late still fires for that session.
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close) VALUES('KR','000660',$1,55)`, [day]);
  assert.deepEqual((await checkWatchAlerts('KR', now)).fired.map((f) => f.id), [ids.late]);

  const list = await listWatchlist('KR', now);
  const s = list.items.find((i) => i.symbol === '005930');
  assert.equal(list.items.length, 2);
  assert.deepEqual([s.name, s.note, s.close, s.change1, s.change20, s.stale, s.held, s.day], ['삼성전자', '반도체', 110, 10, 10, false, false, day]);
  assert.deepEqual(s.signals.map((x) => [x.kind, x.side, x.day]), [['breakout20', 'buy', day]]);
  const byKind = Object.fromEntries(s.alerts.map((a) => [a.kind, a]));
  assert.equal(byKind.price_above.active, false, 'target alert switched off');
  assert.equal(byKind.change_up.active, true);
  assert.equal(byKind.change_up.lastFiredDay, day);
  assert.equal(byKind.price_below.lastFiredDay, null);
  assert.equal(byKind.change_down.text, '하루 -5% 이상 내리면');

  const tool = await axTool('watchlist_status').run({ market: 'KR' }, { mode: 'paper', owner: true, now: () => now });
  assert.equal(tool.items.length, 2);
  assert.equal(typeof await axAction('watchlist_change').draft({ change: 'add', market: 'KR', symbol: '999999' }), 'string');
  const card = await axAction('watchlist_change').draft({ change: 'alert', market: 'KR', symbol: '000020', kind: 'price_below', value: 9000 });
  assert.match(card.description, /종가 9,000 이하/);
  assert.match(await axAction('watchlist_change').execute({ change: 'alert', market: 'KR', symbol: '000020', kind: 'price_below', value: 9000 }, {}), /동화약품 알림을 걸었습니다/);

  await changeWatchlist({ action: 'unalert', id: ids.signal });
  await changeWatchlist({ action: 'remove', market: 'KR', symbol: '005930' });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM watch_alerts WHERE symbol='005930'`)).rows[0].n, 0, 'alerts go with the symbol');
  assert.deepEqual((await listWatchlist(null, now)).items.map((i) => i.symbol), ['000660', '000020']);
} finally {
  await db.end();
}
