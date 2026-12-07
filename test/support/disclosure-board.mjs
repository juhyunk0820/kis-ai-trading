import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { saveDisclosures } from '../../src/dart.ts';
import { disclosureBoard } from '../../src/disclosure-board.ts';

assert.match(process.argv[2], /^test_dboard_[0-9a-f]{32}$/);
const row = (receiptNo, symbol, corpName, reportName, receivedDate) => ({ receiptNo, symbol, corpName, reportName, receivedDate, exchange: 'KOSPI', filer: corpName, remark: '' });
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  assert.equal((await disclosureBoard(db, {})).day, null);
  await saveDisclosures('20261203', [
    row('20261203000001', '000001', '가나전자', '분기보고서 (2026.09)', '20261203'),
    row('20261203000002', '005930', '삼성전자', '연결재무제표기준영업(잠정)실적(공정공시)', '20261203'),
    row('20261203000003', '000002', '다라바이오', '전환사채권발행결정', '20261203'),
    row('20261203000004', '000660', 'SK하이닉스', '현금ㆍ현물배당결정', '20261203'),
  ], db);
  await saveDisclosures('20261120', [row('20261120000001', '000003', '마바건설', '횡령ㆍ배임혐의발생', '20261120'), row('20261120000002', '000004', '사아', '조회공시요구', '20261020')], db);
  await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings) VALUES(now(),0,0,1,$1)`, [JSON.stringify([{ market: 'KR', symbol: '005930', quantity: 1 }])]);
  await db.query(`INSERT INTO strategies(name,market,status,signal_symbols) VALUES('s','KR','signal',ARRAY['000660'])`);

  const all = await disclosureBoard(db, {});
  assert.equal(all.day, '2026-12-03'); assert.deepEqual(all.days.map((d) => d.day), ['2026-12-03', '2026-11-20', '2026-10-20']);
  assert.deepEqual(all.items.slice(0, 2).map((i) => [i.symbol, i.held, i.watched]).sort(), [['000660', false, true], ['005930', true, false]]);
  assert.equal(all.items[2].symbol, '000002'); assert.equal(all.items[2].risk.label, 'CB·BW·EB·유상증자');
  assert.deepEqual(all.counts, { risk: 1, earnings: 1, major: 1, ownership: 0, periodic: 1, fair: 0, other: 0 });
  assert.equal(all.items.find((i) => i.symbol === '000001').url, 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261203000001');

  assert.deepEqual((await disclosureBoard(db, { scope: 'mine' })).items.map((i) => i.symbol).sort(), ['000660', '005930']);
  assert.deepEqual((await disclosureBoard(db, { kind: 'periodic' })).items.map((i) => i.symbol), ['000001']);
  assert.deepEqual((await disclosureBoard(db, { q: '바이오' })).items.map((i) => i.symbol), ['000002']);
  assert.deepEqual((await disclosureBoard(db, { q: '%' })).items.length, 4, 'wildcards are not patterns');
  // Risk scope: block filings stay 90 days and caution filings 30 days back from the chosen day.
  assert.deepEqual((await disclosureBoard(db, { scope: 'risk' })).items.map((i) => i.symbol), ['000002', '000003']);
  assert.equal((await disclosureBoard(db, { day: '2026-11-20' })).items.length, 1);
  assert.equal((await disclosureBoard(db, { day: '1999-01-01' })).day, '2026-12-03');
} finally {
  await db.end();
}
