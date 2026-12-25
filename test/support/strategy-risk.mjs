import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { db, initDb } from '../../src/db.ts';
import { getStrategy } from '../../src/strategy-settings.ts';
import { previewStrategy, testStrategyDecision } from '../../src/strategy.ts';
import { collectDisclosures, riskFlags, saveDisclosures } from '../../src/dart.ts';

assert.equal(process.env.APP_MODE, 'paper');
assert.match(process.argv[2], /^test_risk_[0-9a-f]{32}$/);
globalThis.fetch = async () => { throw Error('External requests are disabled during this test'); };
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T21:00:00+09:00') });
  await db.query(`INSERT INTO valuations(as_of,holdings,account_details) VALUES
    ('2026-12-03T11:59Z','[{"market":"KR","symbol":"000004","quantity":5}]','{"cash":{"KRW":1000000}}')`);
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES
    ('KR','000001','KOSPI','횡령 회사'),('KR','000002','KOSDAQ','지난 CB 회사'),('KR','000003','KOSPI','깨끗한 회사'),
    ('KR','000004','KOSDAQ','관리 보유 회사')`);
  await db.query(`INSERT INTO instrument_meta(market,symbol,administrative) VALUES('KR','000004',true)`);
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
    SELECT 'KR',s,d::date,c,100 FROM (VALUES
      ('000001','2026-12-02',100),('000001','2026-12-03',101),('000002','2026-12-02',50),('000002','2026-12-03',52),
      ('000003','2026-11-20',101),('000003','2026-11-23',102),('000003','2026-11-24',103),('000003','2026-11-25',104),
      ('000003','2026-11-26',110),('000003','2026-12-02',100),('000003','2026-12-03',103),
      ('000002','2026-11-25',49),('000004','2026-12-02',10),('000004','2026-12-03',9)) AS v(s,d,c)`);
  const filing = (receiptNo, symbol, reportName, receivedDate) =>
    ({ receiptNo, symbol, exchange: 'KOSPI', corpName: symbol, reportName, filer: symbol, receivedDate, remark: '' });
  await saveDisclosures('20261130', [
    filing('20261130000001', '000001', '횡령ㆍ배임혐의발생', '2026-11-30'),
    filing('20261130000002', '000003', '[기재정정]유상증자결정(종속회사의주요경영사항)해제', '2026-11-30'),
    filing('20261130000003', '000003', '분기보고서 (2026.09)', '2026-11-30'),
  ]);
  await saveDisclosures('20261020', [filing('20261020000001', '000002', '주요사항보고서(전환사채권발행결정)', '2026-10-20')]);
  const stored = (await db.query('SELECT receipt_no,category,severity FROM disclosures ORDER BY receipt_no')).rows;
  assert.deepEqual(stored.map(r => [r.receipt_no.slice(-1), r.category, r.severity]),
    [['1', 'dilution', 'caution'], ['1', 'embezzlement', 'block'], ['2', null, null], ['3', null, null]]);

  // Feedback: one filled buy and one unfilled sell from the current strategy.
  await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,strategy_version) VALUES
    ('D-1','KR','000003','깨끗한 회사','KOSPI','2026-11-20','buy',10,100,'합성',1),
    ('D-2','KR','000002','지난 CB 회사','KOSDAQ','2026-11-25','sell',3,50,'합성',1)`);
  await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date)
    VALUES('O-1','D-1','KR','000003','KOSPI','buy',10,100,10,1000,'filled','2026-11-20')`);

  const settings = (await getStrategy('KR')).settings;
  const {defaultScoring}=await import('../../src/strategy-settings.ts');
  const weighted=await previewStrategy('KR',{...settings,ranking:'weighted',scoring:defaultScoring});
  assert.equal(weighted.input.selection.eligible,3);
  assert.equal(weighted.input.inputs[0].symbol,'000004');
  assert.equal(weighted.input.inputs[0].buyAllowed,false);
  assert.ok(!weighted.input.inputs.some(x=>x.symbol==='000001'));
  assert.ok(weighted.input.inputs.every(x=>x.selection.factors.stability===null));
  const preview = await previewStrategy('KR', settings);
  assert.equal(preview.day, '2026-12-04');
  const symbols = preview.input.inputs.map(x => x.symbol).sort();
  assert.deepEqual(symbols, ['000002', '000003', '000004'], 'a risk company is not offered unless held');
  const held = preview.input.inputs.find(x => x.symbol === '000004');
  assert.equal(held.buyAllowed, false); assert.deepEqual(held.risk, ['관리종목']);
  assert.equal(preview.input.inputs.find(x => x.symbol === '000003').buyAllowed, undefined);
  assert.equal(preview.riskRule.heldSymbols, 2);
  const fb = preview.input.feedback;
  assert.equal(fb.all.count, 2); assert.equal(fb.all.fillRate, 50);
  assert.equal(fb.buy.avg1dPct, 1); assert.equal(fb.buy.avg5dPct, 10); assert.equal(fb.buy.avg20dPct, null);
  assert.equal(fb.sell.avg1dPct, 2); assert.equal(fb.currentStrategy.version, 1);
  assert.deepEqual(fb.recent.map(r => [r.symbol, r.fill]), [['000002', 'none'], ['000003', 'all']]);
  assert.match(preview.instructions, /buyAllowed/); assert.match(preview.instructions, /feedback/);

  const ref = (s) => preview.input.inputs.find(x => x.symbol === s).ref;
  const picks = [
    { ref: ref('000004'), side: 'buy', quantity: 1, limitPct: 0, reason: '막혀야 함' },
    { ref: ref('000003'), side: 'buy', quantity: 1, limitPct: 0, reason: '허용' },
  ];
  const result = await testStrategyDecision('KR', settings, { model: 'm', apiKey: 'k' }, async () => Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ picks, feedbackUsed: ' 지난 매수 성과를 보고 근거를 더 엄격히 봤다. ' }) }] }],
  }));
  assert.deepEqual(result.picks.map(p => p.symbol), ['000003']);
  assert.equal(result.feedbackUsed, '지난 매수 성과를 보고 근거를 더 엄격히 봤다.');
  assert.match(preview.instructions, /feedbackUsed/);

  // An intraday filing reaches the order-time check.
  await saveDisclosures('20261204', [filing('20261204000001', '000003', '조회공시요구(현저한시황변동)', '2026-12-04')]);
  assert.deepEqual([...(await riskFlags(db, ['000003'], '2026-12-04')).keys()], ['000003']);
  assert.equal((await riskFlags(db, ['000003'], '2026-12-03')).size, 0);

  const asked = [];
  await collectDisclosures('a'.repeat(40), new Date(), async (url) => {
    const u = new URL(String(url));
    asked.push(u.searchParams.get('bgn_de') + u.searchParams.get('corp_cls'));
    return Response.json(u.searchParams.get('corp_cls') === 'K' ? { status: '013', message: '조회된 데이타가 없습니다.' } :
      { status: '000', total_page: 1, list: [{ corp_cls: 'Y', stock_code: '000003', corp_name: 'x', report_nm: '감자결정',
        rcept_no: u.searchParams.get('bgn_de') + '000099', flr_nm: 'x', rcept_dt: u.searchParams.get('bgn_de'), rm: '' }] });
  });
  assert.deepEqual(asked, ['20261203Y', '20261203K', '20261202Y', '20261202K',
    '20260904Y', '20260904K', '20260905Y', '20260905K', '20260906Y', '20260906K']);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM disclosures WHERE category='capital_reduction'")).rows[0].n, 5);
} finally {
  await db.end();
}
