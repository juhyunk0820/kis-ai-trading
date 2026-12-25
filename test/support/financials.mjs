import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { db, initDb } from '../../src/db.ts';
import { financialHealth } from '../../src/financials.ts';
import { financialCollector } from '../../src/financial-backfill.ts';

assert.match(process.argv[2], /^test_fin_[0-9a-f]{32}$/);
function zip(name, data) {
  const body = deflateRawSync(data), n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(body.length, 18); local.writeUInt16LE(n.length, 26);
  const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(body.length, 20); dir.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([local, n, body, dir, n, end]);
}
const calls = [];
const fetcher = async (url, init) => {
  calls.push(url);
  if (url.includes('corpCode.xml')) return new Response(zip('CORPCODE.xml', Buffer.from('<result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list></result>')));
  if (url.includes('fnlttSinglAcnt')) {
    const u = new URL(url);
    assert.equal(u.searchParams.get('corp_code'), '00126380');
    if (u.searchParams.get('bsns_year') === '2025') return Response.json({ status: '013', message: '조회된 데이타가 없습니다.' });
    const r = (account_nm, a, b) => ({ fs_div: 'CFS', account_nm, thstrm_amount: a, frmtrm_amount: b, bfefrmtrm_amount: '' });
    return Response.json({ status: '000', list: [r('매출액', '300', '250'), r('영업이익', '40', '30'), r('당기순이익', '30', '20'), r('자산총계', '500', '450'), r('부채총계', '150', '140'), r('자본총계', '350', '310'), r('유동자산', '200', '180'), r('유동부채', '100', '90'), r('자본금', '10', '10')] });
  }
  assert.equal(init.headers['User-Agent'], 'agent a@example.invalid');
  if (url.endsWith('company_tickers.json')) return Response.json({ 0: { ticker: 'AAPL', cik_str: 320193 } });
  if (url.includes('CIK0000320193')) return Response.json({ facts: { 'us-gaap': {
    Revenues: { units: { USD: [{ end: '2025-09-27', start: '2024-09-29', val: 400, form: '10-K', filed: '2025-11-01' }] } },
    NetIncomeLoss: { units: { USD: [{ end: '2025-09-27', start: '2024-09-29', val: 100, form: '10-K', filed: '2025-11-01' }] } },
    Assets: { units: { USD: [{ end: '2025-09-27', val: 360, form: '10-K', filed: '2025-11-01' }] } } } } });
  return new Response('', { status: 404 });
};
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  const now = new Date('2026-12-07T00:00:00Z');
  assert.match((await financialHealth(db, 'KR', '005930', { now, fetcher })).notice, /OpenDART 키/);
  assert.match((await financialHealth(db, 'US', 'AAPL', { now, fetcher })).notice, /-Provider SEC/);
  assert.match((await financialHealth(db, 'KR', '005930', { now, fetcher, fixture: true, dartKey: 'k' })).notice, /합성 계좌/);
  assert.equal(calls.length, 0);

  const kr = await financialHealth(db, 'KR', '005930', { now, fetcher, dartKey: 'k'.repeat(40) });
  assert.equal(kr.statements.source, '금융감독원 OpenDART · 2024년 사업보고서 주요계정', 'falls back a year when last year is not filed yet');
  assert.deepEqual(kr.statements.years.map((y) => [y.year, y.revenue]), [[2024, 300], [2023, 250]]);
  assert.equal(kr.health.checks.length, 10); assert.ok(kr.health.score > 70);
  const before = calls.length;
  await financialHealth(db, 'KR', '005930', { now, fetcher, dartKey: 'k'.repeat(40) });
  assert.equal(calls.length, before, 'cached for a week');
  assert.match((await financialHealth(db, 'KR', '999999', { now, fetcher, dartKey: 'k'.repeat(40) })).notice, /회사 코드/);
  assert.equal(calls.filter((u) => u.includes('corpCode.xml')).length, 1, 'company codes are kept for 30 days');

  const us = await financialHealth(db, 'US', 'AAPL', { now, fetcher, secAgent: 'agent a@example.invalid' });
  assert.equal(us.statements.years[0].revenue, 400); assert.equal(us.health.checks.find((c) => c.label === '순이익률').value, '25.0%');
  assert.match((await financialHealth(db, 'US', 'ZZZZ', { now, fetcher, secAgent: 'agent a@example.invalid' })).notice, /SEC 발행사 번호/);
  assert.equal(calls.filter(u => u.endsWith('company_tickers.json')).length, 1);

  let time = new Date('2026-12-19T09:00:00Z');
  const advance = (seconds) => { time = new Date(+time + 1000 * seconds); };
  const state = {};
  const options = { mode: 'paper', dartKey: 'k'.repeat(40), secAgent: 'agent a@example.invalid' };
  const stop = new AbortController();
  const collect = financialCollector(db, async (key, progress) => { state[key.slice(-2)] = progress; }, () => time, fetcher);
  await collect({...options,mode:'live'}, stop.signal);
  await collect({...options,mode:'fixture'}, stop.signal);
  await collect(options, AbortSignal.abort());
  assert.deepEqual(state, {});
  await collect(options, stop.signal);
  assert.equal(state.KR.status, 'disabled');
  await db.query(`INSERT INTO strategy_revisions(market,version,settings)
    SELECT market,2,settings || jsonb_build_object('ranking','weighted','scoring',jsonb_build_object('weights',
      jsonb_build_object('financial',CASE WHEN market='KR' THEN 15 ELSE 0 END,'size',15)))
    FROM strategy_revisions WHERE version=1`);
  await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES
    ('KR','005930','삼성전자','KOSPI'),('US','AAPL','Apple','NAS'),('US','AAA','A','NAS'),('US','BBB','B','NAS');
    INSERT INTO daily_prices(market,symbol,day,close,volume) VALUES
    ('US','AAPL','2026-12-18',2,1),('US','AAA','2026-12-18',1,100),('US','BBB','2026-12-18',4,50)`);
  await db.query('INSERT INTO valuations(as_of,holdings) VALUES($1,$2)',[time,JSON.stringify([{market:'US',symbol:'AAPL',quantity:1}])]);
  advance(60);
  await collect({mode:'paper'}, stop.signal);
  assert.equal(state.KR.status, 'credentials');
  assert.equal(state.US.status, 'credentials');
  advance(60);
  await collect(options, stop.signal);
  assert.equal(state.KR.ready, 1);
  assert.equal(state.US.total, 3);
  assert.equal(state.US.ready, 1, 'AAPL is held and precedes both more liquid symbols');
  advance(14);
  const snapshots = async () => (await db.query("SELECT symbol FROM financial_snapshots WHERE symbol IN ('AAA','BBB') ORDER BY symbol")).rows.map(r => r.symbol);
  await collect(options, stop.signal);
  assert.deepEqual(await snapshots(), []);
  advance(1);
  await collect(options, stop.signal);
  assert.deepEqual(await snapshots(), ['BBB']);
  advance(15);
  await collect(options, stop.signal);
  assert.deepEqual(await snapshots(), ['AAA','BBB']);
  assert.equal(state.US.unavailable, 2);
  assert.equal(calls.filter(u => u.endsWith('company_tickers.json')).length, 2, 'one refresh after expiry');
  time = new Date('2026-12-21T14:00:00Z');
  await collect(options, stop.signal);
  assert.equal(state.US.status, 'paused', 'pre-market');
  advance(3600);
  await collect(options, stop.signal);
  assert.equal(state.US.status, 'paused', 'regular session');
  advance(7*3600);
  await collect(options, stop.signal);
  assert.equal(state.KR.status, 'paused', 'pre-market');
  assert.equal(state.US.status, 'idle');
  time = new Date('2026-12-27T10:00:00Z');
  let failed = 0;
  const failing = financialCollector(db, async (key, progress) => { state[key.slice(-2)] = progress; }, () => time, async () => {
    failed++;
    throw Error(options.dartKey);
  });
  await failing(options, stop.signal);
  assert.equal(state.US.status, 'retry');
  assert.equal(state.KR.status, 'retry');
  assert.ok(!JSON.stringify(state).includes(options.dartKey));
  advance(59);
  await failing(options, stop.signal);
  assert.equal(failed, 2, 'failed requests are rate limited per market');
  const readApple = async () => (await db.query("SELECT data,fetched_at FROM financial_snapshots WHERE symbol='AAPL'")).rows[0];
  const prior = await readApple();
  assert.equal(prior.data.years[0].assets,360);
  await financialHealth(db,'US','AAPL',{...options, now:time,fetcher:async () => Response.json({0:{ticker:'OTHER', cik_str:100}})});
  assert.deepEqual(await readApple(), prior, 'a missing filing must not erase or re-date a valid snapshot');
} finally {
  await db.end();
}
