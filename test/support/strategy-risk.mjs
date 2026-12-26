import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { db, initDb } from '../../src/db.ts';
import { getStrategy } from '../../src/strategy-settings.ts';
import { planSession, previewStrategy, testStrategyDecision } from '../../src/strategy.ts';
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
  const key = {model:'synthetic', apiKey:'synthetic'};
  const state = async () => (await db.query("SELECT value,updated_at FROM worker_state WHERE key='planning-KR'")).rows[0];
  let events = 0;
  const run = fetcher => planSession(key, 'KR', '2026-12-04', fetcher, undefined, () => true, () => { events++; });
  const empty = await run();
  assert.match(empty.waiting, /후보가 없습니다/);
  const first = await state();
  assert.equal(first.value.waiting, empty.waiting);
  assert.equal(first.value.failedStage, 'selection');
  assert.equal(first.value.shortlist, 0);
  const before = events;
  assert.deepEqual(await run(), empty);
  assert.deepEqual(await state(), first, 'repeated empty-screening retries must not rewrite progress');
  assert.equal(events, before);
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
  assert.match(preview.instructions, /holdReasons\.buy.+holdReasons\.sell/);
  const reasons = {buy:'매수 신호가 약함', sell:'매도 근거가 부족함'};
  const heldResult = await testStrategyDecision('KR', settings, key, async (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.instructions, preview.instructions);
    assert.ok(body.text.format.schema.required.includes('holdReasons'));
    assert.deepEqual(body.text.format.schema.properties.holdReasons.required, ['buy', 'sell']);
    assert.ok(body.text.format.schema.required.includes('holds'));
    assert.deepEqual(body.text.format.schema.properties.holds.items.required, ['ref', 'side', 'reason']);
    return Response.json({status:'completed', output:[{type:'message', content:[
      {type:'output_text', text:JSON.stringify({picks:[], holdReasons:reasons, feedbackUsed:''})}
    ]}]});
  });
  assert.deepEqual(heldResult.holdReasons, reasons);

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
  assert.deepEqual(await state(), first, 'a preview and a model test do not advance the automatic run');
  await assert.rejects(run(async () => {
    const current = (await state()).value;
    assert.equal(current.stage, 'model');
    assert.equal(current.shortlist, 3);
    assert.equal(current.power, undefined, 'KR has no US pre-open power scan');
    assert.deepEqual(current.estimate, {total:3, known:3, buyable:3});
    throw Error('private provider details');
  }), /private provider details/);
  const failed = (await state()).value;
  assert.equal(failed.stage, 'failed');
  assert.equal(failed.failedStage, 'model');
  assert.doesNotMatch(JSON.stringify(failed), /private provider details|synthetic/);
  // A monitoring-only write failure must not cancel the decision or produce duplicate calls on retry.
  await db.query("ALTER TABLE worker_state ADD CONSTRAINT simulate_outage CHECK (key <> 'planning-KR') NOT VALID");
  assert.equal((await db.query('SELECT 1 FROM evaluation_runs')).rowCount, 0, 'previews and failed calls are not decisions');
  const {setRoleModel} = await import('../../src/ai-roles.ts');
  await setRoleModel('preopen', 'synthetic-routed');
  const holds = [{ref:ref('000002'), side:'buy', reason:'신호 대기'}, {ref:ref('000003'), side:'buy', reason:'모순'}];
  assert.deepEqual(await run(async () => Response.json({
    status: 'completed', model:'routed-snapshot', output: [{ type:'message', content:[{ type:'output_text', text:JSON.stringify({picks, holds, holdReasons:reasons}) }] }],
  })), {picks:1});
  const marker = (await db.query("SELECT value FROM worker_state WHERE key='plan-KR-2026-12-04'")).rows[0].value;
  assert.deepEqual([marker.proposedBuys, marker.proposedSells, marker.riskBlocked, marker.picks], [2, 0, 1, 1]);
  assert.deepEqual(marker.holdReasons, {buy:'', sell:reasons.sell}, 'a risk exclusion is not a model hold');
  assert.deepEqual(marker.estimate, {total:3, known:3, buyable:3});
  assert.equal(marker.power, undefined);
  const [event] = (await db.query('SELECT event FROM evaluation_runs')).rows.map(r => r.event);
  const {call} = event;
  assert.equal(marker.model, 'synthetic-routed');
  assert.deepEqual([call.model,call.resolvedModel], ['synthetic-routed','routed-snapshot']);
  assert.equal((await db.query('SELECT 1 FROM ai_calls WHERE id=$1 AND trace_id=$2 AND model=$3 AND prompt_version=$4 AND ok',
    [call.callId, call.traceId, call.model, call.promptVersion])).rowCount, 1);
  assert.deepEqual(event.holdReasons, marker.holdReasons);
  assert.equal(event.invalidHolds, 1);
  const bySymbol = Object.fromEntries(event.inputs.map(i => [i.symbol, i]));
  assert.equal(bySymbol['000002'].kind, 'hold');
  assert.equal(bySymbol['000002'].reason, '신호 대기');
  assert.equal(bySymbol['000003'].kind, 'buy');
  assert.ok(bySymbol['000003'].candidateId);
  const excluded = bySymbol['000004'];
  assert.deepEqual([excluded.kind, excluded.blocked, excluded.quantity, excluded.effectiveQuantity, excluded.candidateId],
    ['buy','risk',1,0,null]);
  const complete = events;
  assert.equal(await run(), undefined);
  assert.equal(events, complete);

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
