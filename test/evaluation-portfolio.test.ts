import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { evaluatePortfolio, type PortfolioInput } from '../src/evaluation-portfolio.ts';
import { loadPortfolio } from '../src/evaluation-nav.ts';

const row = (day: string, navKrw: number): PortfolioInput[number] => ({
  day, navKrw, externalKrw: 0, flowAtEnd: null, usdExposure: false, fx: null,
  fxSource: null, costsIncluded: true, riskFreeDaily: 0,
});
const base = row('2026-12-01', 1000);
const drop = { ...row('2026-12-02', 1400), externalKrw: 500, flowAtEnd: true };
const rebound = { ...row('2026-12-03', 1480), externalKrw: -200, flowAtEnd: true };
const near = (v: number | null, n: number) => assert.ok(v !== null && Math.abs(v - n) < 1e-10, String(v));

test('NAV compounds daily returns net of confirmed external flows and includes the initial peak', () => {
  // (1400-500)/1000 = 0.9, (1480+200)/1400 = 1.2. Daily excess returns are -0.11 and 0.18.
  const x = evaluatePortfolio([base, { ...drop, riskFreeDaily: 0.01 }, { ...rebound, riskFreeDaily: 0.02 }]);
  near(x.returnPct, 8);
  near(x.drawdownPct, -10);
  near(x.riskAdjusted, 0.035 / Math.sqrt(2 * 0.145 ** 2));
  assert.deepEqual([x.observations, x.days, x.riskDays, x.reason], [3, 2, 2, null]);
});

test('missing account evidence never produces an estimated return, drawdown or risk score', () => {
  for (const input of [
    [], [base], [base, { ...drop, navKrw: null }], [base, { ...drop, navKrw: NaN }],
    [base, { ...drop, externalKrw: null }], [base, { ...drop, flowAtEnd: null }],
    [base, { ...drop, externalKrw: 0, flowAtEnd: false }],
    [base, { ...drop, costsIncluded: null }], [base, { ...drop, usdExposure: null }],
    [base, { ...drop, usdExposure: true, fx: null, fxSource: 'KIS' }],
    [base, { ...drop, usdExposure: true, fx: 1300, fxSource: null }],
    [base, rebound], [base, base], [drop, base], [base, { ...drop, day: '2026-02-30' }],
  ]) {
    const x = evaluatePortfolio(input);
    assert.deepEqual([x.returnPct, x.drawdownPct, x.riskAdjusted, x.days], [null, null, null, 0]);
    assert.ok(x.reason);
  }
});

test('USD returns are already included in broker NAV and must not be converted twice', () => {
  // 1.10 local return factor × 1.05 FX factor. No deposit for an internal exchange.
  const usd = { ...base, usdExposure: true, fx: 1000, fxSource: 'KIS' };
  const next = { ...usd, day: drop.day, navKrw: 1155, fx: 1050 };
  const x = evaluatePortfolio([usd, next]);
  near(x.returnPct, 15.5);
  near(x.drawdownPct, 0);
  assert.equal(x.riskAdjusted, null);
  assert.equal(evaluatePortfolio([usd, { ...next, fxSource: 'other' }]).returnPct, null);
});

test('missing risk-free data or zero excess variance suppresses only the risk score', () => {
  const missing = evaluatePortfolio([base, { ...drop, riskFreeDaily: null }, rebound]);
  near(missing.returnPct, 8);
  near(missing.drawdownPct, -10);
  assert.equal(missing.riskAdjusted, null);
  assert.equal(missing.riskDays, 1);
  assert.match(missing.reason!, /무위험/);
  const flat = evaluatePortfolio([base, row(drop.day, 1000), row(rebound.day, 1000)]);
  assert.equal(flat.returnPct, 0);
  assert.equal(flat.riskAdjusted, null);
  assert.match(flat.reason!, /표준편차/);
});

test('as-of query keeps only completed Seoul days and reviews observed by the cutoff', {
  skip: !process.env.TEST_EXTERNAL_DATABASE_URL,
}, async () => {
  const c = new pg.Client({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
  await c.connect();
  try {
    await c.query(`
      BEGIN;
      SET LOCAL search_path TO pg_temp;
      CREATE TEMP TABLE valuations(as_of timestamptz, nav numeric, fx numeric, holdings jsonb, account_details jsonb);
      CREATE TEMP TABLE report_cash_flow_reviews(day date, external_krw numeric, reviewed_at timestamptz, sequence bigint);
      INSERT INTO valuations VALUES
        ('2026-12-01T14:59Z', 900, null, '[]', '{"cash":{"USD":0},"overseasSecuritiesKrw":0}'),
        ('2026-12-01T15:00Z', 111, null, '[]', NULL),
        ('2026-12-02T14:59Z', 1000, 1300, '[{"market":"US"}]', '{"exchangeRateUsdKrw":1300,"mode":"live"}'),
        ('2026-12-02T15:00Z', 1100, null, '[]', NULL);
      INSERT INTO report_cash_flow_reviews VALUES
        ('2026-12-02', 20, '2026-12-02T15:05Z', 1),
        ('2026-12-02', 0, '2026-12-02T15:05Z', 2),
        ('2026-12-02', 30, '2026-12-02T16:15Z', 3);
      COMMIT;
      BEGIN READ ONLY;
      SET LOCAL search_path TO pg_temp;`);
    const input = await loadPortfolio(c, '2026-12-02T16:00:00Z');
    assert.deepEqual(input.map(r => [r.day, r.navKrw, r.externalKrw, r.usdExposure, r.fxSource]), [
      ['2026-12-01', 900, null, false, null], ['2026-12-02', 1000, 0, true, 'KIS'],
    ]);
    assert.equal(evaluatePortfolio(input).returnPct, null);
    assert.equal((await loadPortfolio(c, '2026-12-02T17:00:00Z'))[1].externalKrw, 30);
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
});
