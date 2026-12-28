import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { diffHoldings, gurus, parseInfoTable } from '../src/gurus.ts';

const table = (rows: string) => `<?xml version="1.0"?><ns1:informationTable xmlns:ns1="http://www.sec.gov/edgar/document/thirteenf/informationtable">${rows}</ns1:informationTable>`;
const row = (name: string, cusip: string, value: number, shares: number, extra = '') =>
  `<ns1:infoTable><ns1:nameOfIssuer>${name}</ns1:nameOfIssuer><ns1:titleOfClass>COM</ns1:titleOfClass><ns1:cusip>${cusip}</ns1:cusip><ns1:value>${value}</ns1:value>` +
  `<ns1:shrsOrPrnAmt><ns1:sshPrnamt>${shares}</ns1:sshPrnamt><ns1:sshPrnamtType>SH</ns1:sshPrnamtType></ns1:shrsOrPrnAmt>${extra}<ns1:investmentDiscretion>SOLE</ns1:investmentDiscretion></ns1:infoTable>`;

test('13F 정보표: 네임스페이스, 같은 CUSIP 합산, 옵션 구분, 2023년 이전 천 달러 단위', () => {
  const xml = table(row('APPLE INC', '037833100', 1000, 10) + row('APPLE INC', '037833100', 500, 5) + row('APPLE INC', '037833100', 70, 1, '<ns1:putCall>Put</ns1:putCall>') +
    row('AT&amp;T INC', '00206R102', 30, 3) + row('BOND', '123456AB1', 9, 9).replace('>SH<', '>PRN<') + row('BAD', 'XYZ', 1, 1));
  const now = parseInfoTable(xml, '2025-02-14');
  assert.deepEqual(now.map((r) => [r.cusip, r.putCall, r.shares, r.value]), [['037833100', '', 15, 1500], ['037833100', 'put', 1, 70], ['00206R102', '', 3, 30]]);
  assert.equal(now[2].issuer, 'AT&T INC');
  assert.equal(parseInfoTable(xml, '2022-11-14')[0].value, 1_500_000, 'values were in thousands before 2023-01-03');
});
test('13F 변화: 신규·확대·축소·유지·전량 매도', () => {
  const r = (cusip: string, shares: number) => ({ cusip, putCall: '' as const, issuer: cusip, title: '', shares, value: shares * 10 });
  const out = diffHoldings([r('A', 10), r('B', 15), r('C', 5), r('D', 7)], [r('B', 10), r('C', 10), r('D', 7), r('E', 4)]);
  assert.deepEqual(out.map((x) => [x.cusip, x.change, x.changePct, x.shares]),
    [['A', 'new', null, 10], ['B', 'added', 50, 15], ['C', 'reduced', -50, 5], ['D', 'same', 0, 7], ['E', 'sold', -100, 0]]);
  assert.equal(diffHoldings([r('A', 1)], null)[0].change, 'unknown');
  assert.equal(new Set(gurus.map((g) => g.cik)).size, gurus.length);
  assert.ok(gurus.every((g) => /^\d{10}$/.test(g.cik)));
});
test('구루 웹 상세는 평가 비중과 직전 보유 수량 증감을 구분한다', async () => {
  let click!: (e: unknown) => void;
  const root = { innerHTML: '', querySelectorAll: () => [], addEventListener: (_: string, cb: typeof click) => { click = cb; } };
  const data = {
    filing: { url: '', period: '2025-06-30', filed: '2025-08-14', fetchedAt: '2025-08-14' },
    summary: { positions: 2, totalValue: 100, top10Pct: 100, new: 0, sold: 0, added: 1, reduced: 1 },
    options: [], holdings: [
      { cusip: 'A', value: 30, weightPct: 30, shares: 401, change: 'added', changePct: 0.25 },
      { cusip: 'B', value: 70, weightPct: 70, shares: 5, change: 'reduced', changePct: -50 },
    ],
  };
  runInNewContext(readFileSync(new URL('../web/gurus.js', import.meta.url), 'utf8'), {
    document: { getElementById: () => root }, esc: String, note: String, request: async () => data,
  });
  const select = (dataset: object) => click({ target: { closest: () => ({ dataset, hasAttribute: () => false }) } });
  select({ guru: '1' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(root.innerHTML, /30\.00%.*수량 증가 \+0\.25%/);
  assert.match(root.innerHTML, /70\.00%.*수량 감소 -50%/);
  select({ filter: 'added' });
  assert.match(root.innerHTML, /수량 증가 1/);
  assert.doesNotMatch(root.innerHTML, /수량 감소 -50%|비중 확대|비중 축소/);
});
test('구루: SEC 수집, CIK 확인, CUSIP 매핑, 목록·상세·공통 픽', { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
  const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  const schema = 'test_guru_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/gurus.mjs', import.meta.url)), schema], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
