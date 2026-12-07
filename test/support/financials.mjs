import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { db, initDb } from '../../src/db.ts';
import { financialHealth } from '../../src/financials.ts';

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
  assert.match((await financialHealth(db, 'US', 'AAPL', { now, fetcher })).notice, /SEC_USER_AGENT/);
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
} finally {
  await db.end();
}
