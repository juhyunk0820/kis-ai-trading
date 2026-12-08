import assert from 'node:assert/strict';
import { db, initDb } from '../../src/db.ts';
import { eventCalendar } from '../../src/event-calendar.ts';
import { axTool } from '../../src/ax-registry.ts';

assert.match(process.argv[2], /^test_cal_[0-9a-f]{32}$/);
try {
  await initDb();
  const now = new Date('2026-12-08T03:00:00Z');
  await db.query(`INSERT INTO report_schedules(time,weekdays,focus,title) VALUES('18:00','{5}','US','금요일 미국 보고서')`);
  await db.query(`INSERT INTO strategies(name,market,status) VALUES('돌파','KR','signal')`);
  await db.query(`INSERT INTO disclosures(receipt_no,symbol,corp_name,report_name,filer,received_date,category,severity) VALUES
    ('1','005930','삼성전자','주요사항보고서(유상증자결정)','삼성전자','2026-12-07','dilution','caution'),
    ('2','000660','SK하이닉스','기업설명회','SK하이닉스','2026-12-07',NULL,NULL)`);
  await db.query(`INSERT INTO valuations(as_of,holdings) VALUES(now(),'[{"market":"KR","symbol":"005930","quantity":3}]')`);

  const pub = await eventCalendar({ owner: false }, now);
  assert.deepEqual([pub.from, pub.to, pub.today], ['2026-12-01', '2027-01-12', '2026-12-08']);
  const has = (list, date, kind, market) => list.items.some((i) => i.date === date && i.kind === kind && i.market === market);
  assert.ok(has(pub, '2026-12-25', 'holiday', 'KR') && has(pub, '2026-12-25', 'holiday', 'US'));
  assert.ok(has(pub, '2026-12-24', 'short', 'US'));
  assert.ok(has(pub, '2026-12-10', 'expiry', 'KR') && has(pub, '2026-12-18', 'expiry', 'US'));
  assert.ok(!pub.items.some((i) => ['report', 'disclosure', 'review', 'recommend'].includes(i.kind)), 'viewer sees market items only');
  assert.deepEqual(pub.items.map((i) => i.date), [...pub.items.map((i) => i.date)].sort());

  const own = await eventCalendar({ owner: true }, now);
  const reports = own.items.filter((i) => i.kind === 'report');
  assert.deepEqual(reports.map((i) => i.date), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25', '2027-01-01', '2027-01-08']);
  const filings = own.items.filter((i) => i.kind === 'disclosure');
  assert.equal(filings.length, 1, 'only held or watched symbols');
  assert.match(filings[0].detail, /주의 공시.*보유 종목/);
  assert.ok(own.items.some((i) => i.kind === 'recommend' && i.date === '2026-12-08'), 'never run: due today');
  const reviews = own.items.filter((i) => i.kind === 'review');
  assert.ok(reviews.length >= 5 && reviews.every((i) => i.market === 'KR'), 'reviews only where signal strategies exist');
  assert.ok(reviews.some((i) => i.date === '2026-12-30'));

  const narrow = await eventCalendar({ from: '2026-12-20', to: '2027-12-31', owner: false }, now);
  assert.equal(narrow.to, '2027-03-22', 'at most 92 days');
  const tool = await axTool('calendar_events').run({ from: '2026-12-20', to: '2026-12-31' }, { mode: 'paper', owner: false, now: () => now });
  assert.ok(tool.items.every((i) => i.date >= '2026-12-20' && i.date <= '2026-12-31'));
} finally {
  await db.end();
}
