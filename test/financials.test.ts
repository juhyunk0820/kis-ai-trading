import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { healthScore, parseCompanyFacts, parseCorpCodes, parseDartAccounts, unzipSingle } from '../src/financials.ts';

export function zip(name: string, data: Buffer) {
  const body = deflateRawSync(data), n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(0, 42);
  const at = 30 + n.length + body.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([local, n, body, dir, n, end]);
}
test('OpenDART 회사 코드: ZIP 해제, 상장사만', () => {
  const xml = '<result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list>' +
    '<list><corp_code>00999999</corp_code><corp_name>비상장</corp_name><stock_code> </stock_code></list></result>';
  assert.deepEqual(parseCorpCodes(unzipSingle(zip('CORPCODE.xml', Buffer.from(xml))).toString()), [{ corpCode: '00126380', stockCode: '005930', name: '삼성전자' }]);
  assert.throws(() => unzipSingle(Buffer.from('not a zip')), /ZIP/);
});
test('OpenDART 주요계정: 연결 우선, 3개 연도', () => {
  const r = (fs_div: string, account_nm: string, a: string, b: string, c: string) => ({ fs_div, account_nm, thstrm_amount: a, frmtrm_amount: b, bfefrmtrm_amount: c });
  const years = parseDartAccounts({ status: '000', list: [r('CFS', '매출액', '1,000', '900', '800'), r('CFS', '영업이익', '120', '100', '-'), r('CFS', '자산총계', '5,000', '4,800', '4,500'),
    r('OFS', '매출액', '1', '1', '1'), r('CFS', '당기순이익(손실)', '-50', '70', '60')] }, 2025)!;
  assert.deepEqual(years.map((y) => [y.year, y.revenue, y.operatingIncome, y.netIncome, y.assets]), [[2025, 1000, 120, -50, 5000], [2024, 900, 100, 70, 4800], [2023, 800, null, 60, 4500]]);
  assert.equal(parseDartAccounts({ status: '013' }, 2025), null);
});
test('SEC companyfacts: 10-K 연간만, 1년 기간 흐름', () => {
  const f = (end: string, val: number, start?: string, form = '10-K', filed = '2025-11-01') => ({ end, val, start, form, filed });
  const facts = { 'us-gaap': {
    Revenues: { units: { USD: [f('2025-09-27', 400, '2024-09-29'), f('2025-06-28', 90, '2025-03-30', '10-Q'), f('2024-09-28', 380, '2023-10-01'), f('2025-09-27', 100, '2025-06-29')] } },
    NetIncomeLoss: { units: { USD: [f('2025-09-27', 100, '2024-09-29'), f('2024-09-28', 90, '2023-10-01')] } },
    Assets: { units: { USD: [f('2025-09-27', 360), f('2024-09-28', 350)] } },
  } };
  assert.deepEqual(parseCompanyFacts(facts).map((y) => [y.year, y.revenue, y.netIncome, y.assets]), [[2025, 400, 100, 360], [2024, 380, 90, 350]]);
});
test('SEC 연간 총자산만 있어도 규모를 보존하고 재무 점수는 비워 둔다', () => {
  const annual = (year: number, val: number) => ({ end: year+'-12-31', start: year+'-01-01', val, form: '10-K' });
  const years = parseCompanyFacts({'us-gaap': {
    Assets: {units:{USD:[annual(2025,400),annual(2024,300),annual(2023,200)]}},
    Revenues: {units:{USD:[annual(2023,80)]}},
    SalesRevenueNet: {units:{USD:[annual(2024,90),annual(2023,81)]}},
  }});
  assert.deepEqual(years.map(y => [y.year,y.assets,y.revenue]), [[2025,400,null],[2024,300,90],[2023,200,80]]);
  assert.equal(healthScore({market:'US',unit:'USD',source:'',basis:'연결',years}).score,null);
});
test('재무 체력 점수: 10개 항목, 자료 없는 항목은 빼고 환산', () => {
  const y = (year: number, o: object) => ({ year, revenue: null, operatingIncome: null, netIncome: null, assets: null, liabilities: null, equity: null, currentAssets: null, currentLiabilities: null, capital: null, operatingCashFlow: null, ...o });
  const kr = healthScore({ market: 'KR', unit: 'KRW', source: '', basis: '연결', years: [
    y(2025, { revenue: 1000, operatingIncome: 150, netIncome: 100, assets: 1000, liabilities: 400, equity: 600, currentAssets: 300, currentLiabilities: 150, capital: 50 }),
    y(2024, { revenue: 900, operatingIncome: 100, netIncome: 80, assets: 1000, liabilities: 400, equity: 600 })] });
  assert.equal(kr.checks.length, 10);
  assert.deepEqual(kr.checks.map((c) => c.state), ['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
  assert.equal(kr.score, 100); assert.equal(kr.checks[0].value, '10.0%');
  const weak = healthScore({ market: 'KR', unit: 'KRW', source: '', basis: '별도', years: [y(2025, { revenue: 100, operatingIncome: -5, netIncome: -10, assets: 100, liabilities: 120, equity: -20 })] });
  assert.deepEqual(weak.checks.filter((c) => c.state !== 'na').map((c) => [c.label, c.state]),
    [['ROA', 'fail'], ['영업이익률', 'fail'], ['순이익률', 'fail'], ['부채비율', 'fail'], ['자본 상태', 'fail'], ['흑자 지속', 'fail']]);
  assert.equal(weak.score, 0);
  const us = healthScore({ market: 'US', unit: 'USD', source: '', basis: '연결', years: [y(2025, { revenue: 100, netIncome: 10, operatingCashFlow: 8, assets: 100, equity: 50 })] });
  assert.equal(us.checks.at(-1)!.label, '이익의 질'); assert.equal(us.checks.at(-1)!.state, 'warn');
});
test('재무 체력: 전년 자료가 없으면 연속 흑자와 전년 대비 성장을 가산하지 않는다', () => {
  const annual = (year: number, netIncome: number | null) => ({
    year, revenue: null, operatingIncome: null, netIncome, assets: null, liabilities: null,
    equity: null, currentAssets: null, currentLiabilities: null, capital: null, operatingCashFlow: null,
  });
  for (const market of ['KR', 'US'] as const) {
    const score = (...years: ReturnType<typeof annual>[]) =>
      healthScore({ market, unit: market === 'KR' ? 'KRW' : 'USD', source: '', basis: '연결', years });
    const current = annual(2025, 1);
    for (const previous of [[], [annual(2024, null)], [annual(2023, 1)]]) {
      const { score: points, checks } = score(current, ...previous);
      assert.equal(points, null, 'no other available checks');
      assert.equal(checks.at(-1)?.state, 'na');
      assert.equal(checks.at(-1)?.value, '—');
    }
    assert.equal(score(current, annual(2024, 1)).score, 100);
    assert.equal(score(current, annual(2024, -1)).score, 50);
    const gap = healthScore({ market, unit: market === 'KR' ? 'KRW' : 'USD', source: '', basis: '연결',
      years: [{ ...current, revenue: 100, operatingIncome: 10 }, { ...annual(2023, 1), revenue: 50, operatingIncome: 5 }] });
    assert.deepEqual(gap.checks.filter(c => c.group === '성장').map(c => c.state), ['na', 'na']);
  }
});
test('재무 체력: 수집·캐시·키 없음 안내', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_fin_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/financials.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
