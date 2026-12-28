import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { collectGurus, listGurus, mapCusips, readGuru } from '../../src/gurus.ts';

assert.match(process.argv[2], /^test_guru_[0-9a-f]{32}$/);
const table = (rows) => '<informationTable>' + rows.map(([n, c, v, s, pc]) =>
  `<infoTable><nameOfIssuer>${n}</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>${c}</cusip><value>${v}</value><shrsOrPrnAmt><sshPrnamt>${s}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt>${pc ? '<putCall>' + pc + '</putCall>' : ''}</infoTable>`).join('') + '</informationTable>';
const list = [
  { cik: '0000000001', name: '투자자 가', manager: 'Alpha Capital', grp: 'investor', intro: 'a', expect: /alpha/i },
  { cik: '0000000002', name: '투자자 나', manager: 'Beta Partners', grp: 'investor', intro: 'b', expect: /beta/i },
  { cik: '0000000003', name: '연기금', manager: 'Gamma Fund', grp: 'fund', intro: 'c', expect: /gamma/i },
  { cik: '0000000004', name: '잘못된 CIK', manager: 'Delta', grp: 'investor', intro: 'd', expect: /delta/i },
];
const filings = {
  1: { name: 'ALPHA CAPITAL LLC', f: [['0000000001-25-000002', '2025-08-14', '2025-06-30', '13F-HR'], ['0000000001-25-000001', '2025-05-15', '2025-03-31', '13F-HR'],
    ['0000000001-25-000003', '2025-08-20', '2025-06-30', '13F-HR/A'], ['0000000001-24-000009', '2024-11-14', '2024-09-30', '13F-HR'], ['x', '2025-01-01', '', '4']] },
  2: { name: 'Beta Partners LP', f: [['0000000002-25-000001', '2025-08-10', '2025-06-30', '13F-HR']] },
  3: { name: 'GAMMA FUND', f: [['0000000003-25-000001', '2025-08-01', '2025-06-30', '13F-HR']] },
  4: { name: 'SOMEONE ELSE INC', f: [] },
};
const tables = {
  '0000000001-25-000001': table([['APPLE INC', '037833100', 2000, 10], ['COCA COLA', '191216100', 500, 50], ['OLD CO', '999999999', 100, 1]]),
  '0000000001-25-000002': table([['APPLE INC', '037833100', 3000, 15], ['COCA COLA', '191216100', 300, 25], ['NEW CO', '888888888', 700, 7], ['APPLE INC', '037833100', 50, 1, 'Call']]),
  '0000000002-25-000001': table([['APPLE INC', '037833100', 900, 3], ['NEW CO', '888888888', 100, 1], ['COCA COLA', '191216100', 10, 1]]),
  '0000000003-25-000001': table([['APPLE INC', '037833100', 99999, 500], ['COCA COLA', '191216100', 9999, 99]]),
};
const calls = [];
const fetcher = async (url, init) => {
  calls.push(url);
  const ok = (body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  if (url.startsWith('https://api.openfigi.com')) {
    const jobs = JSON.parse(init.body);
    return ok(jobs.map((j) => ({ '037833100': { data: [{ ticker: 'AAPL', name: 'APPLE INC' }] }, '191216100': { data: [{ ticker: 'KO', name: 'COCA-COLA CO' }] } })[j.idValue] ?? { warning: 'No identifier found.' }));
  }
  assert.equal(init.headers['User-Agent'], 'test-agent admin@example.invalid');
  let m = /submissions\/CIK(\d{10})\.json$/.exec(url);
  if (m) { const d = filings[Number(m[1])]; return ok({ name: d.name, filings: { recent: { accessionNumber: d.f.map((x) => x[0]), filingDate: d.f.map((x) => x[1]), reportDate: d.f.map((x) => x[2]), form: d.f.map((x) => x[3]) } } }); }
  m = /edgar\/data\/(\d+)\/(\d{18})\/(.+)$/.exec(url);
  const acc = m[2].slice(0, 10) + '-' + m[2].slice(10, 12) + '-' + m[2].slice(12);
  if (m[3] === 'index.json') return ok({ directory: { item: [{ name: 'primary_doc.xml' }, { name: acc + '-index.htm' }, { name: 'infotable.xml' }] } });
  if (m[3] === 'infotable.xml') return ok(tables[acc]);
  return new Response('', { status: 404 });
};
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  // Holding Apple in the account marks it as mine.
  await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings) VALUES(now(),0,0,1,$1)`, [JSON.stringify([{ market: 'US', symbol: 'AAPL', quantity: 1 }])]);
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list), 4, 'two newest originals for 가, one each for 나 and the fund');
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list), 0, 'stored filings are not fetched again');
  assert.ok(!calls.some((u) => u.includes('000000000125000003')), 'amendments are skipped');
  assert.ok(!calls.some((u) => u.includes('000000000124000009')), 'only the two newest periods');
  assert.equal(await mapCusips(db, fetcher), 2);
  const now = new Date('2025-09-01T00:00:00Z');
  const { items, picks } = await listGurus(db, now);
  const bad = items.find((i) => i.name === '잘못된 CIK');
  assert.match(bad.error, /CIK 확인 필요/); assert.equal(bad.period, null);
  const a = items.find((i) => i.name === '투자자 가');
  assert.deepEqual([a.period, a.filed, a.totalValue, a.positions, a.secName, a.stale], ['2025-06-30', '2025-08-14', 4000, 3, 'ALPHA CAPITAL LLC', false]);
  // Funds are left out of common picks; 가 and 나 both hold Apple, NEW CO and Coca-Cola.
  assert.deepEqual(picks.map((p) => [p.ticker, p.holders, p.value, p.mine]), [['AAPL', 2, 3900, true], ['', 2, 800, false], ['KO', 2, 310, false]].map(([t, h, v, m]) => [t || null, h, v, m]));
  assert.deepEqual(picks[0].names.sort(), ['투자자 가', '투자자 나']);
  assert.equal((await listGurus(db, new Date('2026-01-01T00:00:00Z'))).picks.length, 0, 'filings older than 140 days are stale');
  const g = await readGuru(db, a.id, now);
  assert.equal(g.previousPeriod, '2025-03-31');
  assert.deepEqual(g.summary, { totalValue: 4000, positions: 3, top10Pct: 100, new: 1, added: 1, reduced: 1, sold: 1 });
  assert.deepEqual(g.holdings.map((h) => [h.ticker ?? h.cusip, h.change, h.changePct, h.weightPct, h.mine]),
    [['AAPL', 'added', 50, 75, true], ['888888888', 'new', null, 17.5, false], ['KO', 'reduced', -50, 7.5, false], ['999999999', 'sold', -100, 0, false]]);
  assert.deepEqual(g.options.map((o) => [o.ticker, o.putCall, o.change]), [['AAPL', 'call', 'new']]);
  assert.match(g.filing.url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1\/000000000125000002\/0000000001-25-000002-index\.htm$/);
  assert.equal(await readGuru(db, '999999'), null);

  // Simulate an interrupted legacy write and a subsequent failure while saving a new filing.
  const latest = '0000000001-25-000002';
  await db.query('DELETE FROM guru_holdings WHERE filing_id = (SELECT id FROM guru_filings WHERE accession=$1)', [latest]);
  const previous = await readGuru(db, a.id, now);
  assert.equal(previous.filing.period, '2025-03-31', 'header without holdings is not a complete filing');
  assert.equal((await listGurus(db, now)).items.find(i => i.id === a.id).period, '2025-03-31');
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list.slice(0, 1)), 1);
  assert.deepEqual((await readGuru(db, a.id, now)).holdings, g.holdings, 'legacy header recovered with its original comparisons');
  const next = '0000000001-25-000004';
  filings[1].f.unshift([next, '2025-11-14', '2025-09-30', '13F-HR']);
  tables[next] = table([['REJECT', '123456789', 200, 1]]);
  await db.query("ALTER TABLE guru_holdings ADD CONSTRAINT test_reject CHECK (issuer <> 'REJECT')");
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list.slice(0, 1)), 0);
  assert.equal((await db.query('SELECT id FROM guru_filings WHERE accession=$1', [next])).rowCount, 0, 'failed detail insert rolls back its header');
  assert.equal((await readGuru(db, a.id, now)).filing.period, '2025-06-30');
  await db.query('ALTER TABLE guru_holdings DROP CONSTRAINT test_reject');
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list.slice(0, 1)), 1);
  assert.equal((await readGuru(db, a.id, now)).filing.period, '2025-09-30');
  assert.equal(await collectGurus(db, 'test-agent admin@example.invalid', fetcher, list.slice(0, 1)), 0);
} finally {
  await db.end();
}
