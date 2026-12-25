import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { db, initDb } from '../../src/db.ts';
import { getStrategy, StrategyError } from '../../src/strategy-settings.ts';
import { planSession, previewStrategy, testStrategyDecision } from '../../src/strategy.ts';
import { ModelRequestError } from '../../src/model.ts';

assert.equal(process.env.APP_MODE, 'paper');
assert.ok(process.env.TEST_EXTERNAL_DATABASE_URL);
assert.match(process.argv[2], /^test_strategy_[0-9a-f]{32}$/);
globalThis.fetch = async () => {
  throw Error('External requests are disabled during this test');
};
try {
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name, process.argv[2]);
  await initDb();
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T21:00:00+09:00') });
  await db.query(`INSERT INTO valuations(as_of,holdings,account_details) VALUES
    ('2026-12-03T11:59Z','[]','{"cash":{"USD":5000}}')`);
  await db.query(
    `INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','TEST','NASD','합성 테스트 회사')`,
  );
  await db.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
    VALUES ('US','TEST','2026-12-01',90,330),('US','TEST','2026-12-02',100,1000)`);
  await db.query(`INSERT INTO research(id,market,title,summary,source_url,as_of,received_at,model_allowed)
    VALUES ('SBH-older','WORLD','합성 테스트 회사 공시','최초 보도','https://www.sbhnews.com/news/test',
            '2026-12-03T10:00Z','2026-12-03T10:01Z',true),
           ('SBH-later','WORLD','합성 테스트 회사 공시 정정','다음날 수신','https://www.sbhnews.com/news/test',
            '2026-12-03T10:00Z','2026-12-04T10:01Z',true)`);
  const initial = await getStrategy('US');
  const draft = { ...initial.settings, prompt: '조건을 설명해 주세요.', considerations: '현금 범위만 고려' };
  const preview = await previewStrategy('US', draft);
  assert.equal(preview.eligibleForModel, true);
  assert.equal(preview.input.inputs[0].closeDay, '2026-12-02');
  assert.equal(preview.input.inputs[0].estimatedCashShares, 50);
  assert.deepEqual(preview.input.buyingPower, {
    cashCurrency: 'USD', includesKrwConversion: false, brokerQuantity: 'unverified',
  });
  assert.match(preview.instructions, /USD 예수금/);
  assert.match(preview.instructions, /holdReasons\.buy.+holdReasons\.sell/);
  assert.deepEqual(preview.input.articles.map(a => [a.id,a.source,a.symbols]), [['SBH-older','SBHNews',['TEST']]]);
  const key = { model: 'local-model', apiKey: 'local-synthetic' };
  const expectedPick = { ref: 'S1', side: 'buy', quantity: 1, limitPct: 0, reason: '합성 판정' };
  function reply(picks, feedbackUsed, holdReasons, expected = preview) {
    return async (url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const posted = JSON.parse(init.body);
      assert.equal(posted.instructions, expected.instructions);
      assert.deepEqual(JSON.parse(posted.input), expected.input);
      assert.ok(posted.text.format.schema.required.includes('holdReasons'));
      assert.deepEqual(posted.text.format.schema.properties.holdReasons.required, ['buy', 'sell']);
      assert.equal(posted.model, key.model);
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ picks, feedbackUsed, holdReasons }) }] }],
      });
    };
  }
  const result = await testStrategyDecision('US', draft, key, reply([expectedPick]));
  assert.equal(result.simulated, false);
  assert.deepEqual(result.picks, [
    { ...expectedPick, company: '합성 테스트 회사', symbol: 'TEST', price: 100 },
  ]);
  assert.equal(result.feedbackUsed, '', 'an answer without feedbackUsed shows nothing');
  assert.equal((await testStrategyDecision('US', draft, key, reply([expectedPick], '지어낸 반영 내용'))).feedbackUsed, '', 'no feedback in the input, nothing to report');
  assert.doesNotMatch(preview.instructions, /feedbackUsed/);
  assert.deepEqual((await testStrategyDecision('US', draft, key, reply([]))).picks, []);
  const reasons = { buy: '주문가능수량 미확인', sell: '보유 종목 없음' };
  assert.deepEqual((await testStrategyDecision('US', draft, key, reply([], '', reasons))).holdReasons, reasons);
  assert.equal((await testStrategyDecision('US', draft, key, reply([expectedPick], '', reasons))).holdReasons, undefined);
  await assert.rejects(
    testStrategyDecision('US', draft, key, reply([{ ...expectedPick, ref: 'OUTSIDE' }])),
    /후보 검증/,
  );
  await assert.rejects(
    testStrategyDecision('US', draft, key, async () =>
      Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 }),
    ),
    ModelRequestError,
  );
  await assert.rejects(
    testStrategyDecision('US', draft, null),
    (e) => e instanceof StrategyError && e.status === 409,
  );
  await assert.rejects(
    testStrategyDecision('US', { ...draft, minVolume: 2000 }, key),
    (e) => e instanceof StrategyError && e.status === 409,
  );
  const counts = (
    await db.query(`SELECT
    (SELECT count(*)::int FROM candidates) AS candidates,(SELECT count(*)::int FROM orders) AS orders,
    (SELECT count(*)::int FROM strategy_sessions) AS sessions,(SELECT count(*)::int FROM worker_state) AS plans,
    (SELECT count(*)::int FROM strategy_revisions) AS revisions,(SELECT count(*)::int FROM activity) AS activity`)
  ).rows[0];
  assert.deepEqual(counts, { candidates: 0, orders: 0, sessions: 0, plans: 0, revisions: 2, activity: 0 });
  assert.deepEqual(await getStrategy('US'), initial);
  // An observed USD cash balance has a different meaning from a KIS order check.
  await db.query(`UPDATE valuations SET account_details='{"cash":{"KRW":1000000,"USD":0},"exchangeRateUsdKrw":1400}'`);
  const usdZero = await previewStrategy('US', initial.settings);
  assert.equal(usdZero.input.inputs[0].estimatedCashShares, 0);
  assert.equal(usdZero.input.buyingPower.brokerQuantity, 'unverified');
  assert.deepEqual(await planSession(key, 'US', usdZero.day, reply([], '', reasons, usdZero)), {picks:0});
  const plan = (await db.query('SELECT value FROM worker_state WHERE key=$1', ['plan-US-' + usdZero.day])).rows[0].value;
  assert.deepEqual(plan.holdReasons, reasons);
  assert.equal(plan.feedbackUsed, '');
  const { snapshot } = await import('../../src/snapshot.ts');
  const actual = (await snapshot()).automation.markets.find(m => m.market === 'US');
  assert.equal(actual.day, usdZero.day);
  assert.ok(actual.details.includes('매수 보류 · ' + reasons.buy));
  assert.ok(actual.details.includes('매도 보류 · ' + reasons.sell));
  assert.equal((await db.query('SELECT 1 FROM candidates UNION ALL SELECT 1 FROM orders')).rowCount, 0);
  await db.query(`UPDATE valuations SET account_details='{"cash":{"KRW":1000000}}'`);
  assert.equal((await previewStrategy('US', draft)).input.inputs[0].estimatedCashShares, null);
  // Verify approvals in the isolated paper-mode schema. External fetch is disabled.
  const {chat} = await import('../../src/ax.ts');
  const {changeChatAction} = await import('../../src/chat-actions.ts');
  const {tradeSession} = await import('../../src/execution.ts');
  const instant = new Date('2026-12-03T01:10:00Z');
  mock.timers.setTime(instant.valueOf());
  await db.query("INSERT INTO instruments(market,symbol,exchange,name) VALUES('KR','000660','KOSPI','SK하이닉스')");
  await db.query('UPDATE settings SET running=true');
  let sends=0, available=2;
  const gw={async buyableQuantity(){return available;},
    async quote(){return {market:'KR',symbol:'000660',currency:'KRW',price:100000,kind:'snapshot',receivedAt:instant.toISOString(),sourceTime:null};},
    async order(){return {brokerOrderId:String(++sends),branch:'99'};}};
  const runtime={account:'paper',gateway:gw,now:()=>instant};
  const request='SK하이닉스 1주 100,000원에 매수해줘';
  const first=await chat(request,true,'thread-test-owner','request-buy-001');
  assert.equal(first.action.status,'pending'); assert.equal(sends,0);
  assert.equal((await chat(request,true,'thread-test-owner','request-buy-001')).id,first.id);
  await Promise.all([changeChatAction(first.id,true,runtime),changeChatAction(first.id,true,runtime)]);
  assert.equal(sends,1);
  assert.match((await changeChatAction(first.id,true,runtime)).body.action.result,/체결 0\/1주/);
  const second=await chat(request,true,'thread-test-owner','request-buy-002');
  assert.equal((await changeChatAction(second.id,false,runtime)).body.action.status,'cancelled');
  assert.equal((await changeChatAction(second.id,true,runtime)).body.action.status,'cancelled');
  const third=await chat(request,true,'thread-test-owner','request-buy-003');
  available=0;
  assert.equal((await changeChatAction(third.id,true,runtime)).body.action.status,'failed');
  available=2;
  await tradeSession(gw,'paper','KR','2026-12-03');
  assert.equal(sends,1,'an unsubmitted owner request cannot become a scheduled strategy order');
  // AI 재량 매수 정지: a stopped pre-open buy stays on record but is never sent.
  await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,ai_gate)
    VALUES('D-gate-stopped','KR','000660','SK하이닉스','KOSPI','2026-12-03','buy',1,100000,'게이트 시험','stopped')`);
  assert.deepEqual(await tradeSession(gw,'paper','KR','2026-12-03'),{aigate:1});
  assert.equal(sends,1,'a stopped AI buy is held, not sent');
  await db.query("DELETE FROM candidates WHERE id='D-gate-stopped'");
  const fourth=await chat(request,true,'thread-test-owner','request-buy-004');
  await db.query("UPDATE chat_actions SET expires_at=now()-interval '1 second' WHERE message_id=$1",[fourth.id]);
  assert.equal((await changeChatAction(fourth.id,true,runtime)).body.action.status,'expired');
  const a=await chat('국내 후보 수를 10개로 변경해줘',true,'thread-test-owner','request-edit-01');
  const b=await chat('국내 후보 수를 11개로 변경해줘',true,'thread-test-owner','request-edit-02');
  assert.equal((await changeChatAction(a.id,true,runtime)).body.action.status,'done');
  assert.equal((await changeChatAction(b.id,true,runtime)).body.action.status,'failed');
  assert.equal((await getStrategy('KR')).settings.limit,10);
  mock.timers.setTime(+new Date('2026-12-03T12:00Z'));
  const {defaultScoring,saveStrategy}=await import('../../src/strategy-settings.ts');
  const latest=await getStrategy('US');
  const liquid={...latest.settings,ranking:'weighted',limit:1,rules:[],minVolume:null,preferHeld:false,
    scoring:{...defaultScoring,lookback:5,weights:{liquidity:1,size:0,trend:0,financial:0,stability:0,news:0}}};
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','ZZZ','NASD','우량 합성');
    INSERT INTO daily_prices(market,symbol,day,close,volume)
      SELECT 'US',s,date '2026-12-02'-n,case when s='ZZZ' then 120-n else 3 end,case when s='ZZZ' then 30000 else 50 end
      FROM unnest(array['TEST','ZZZ']) s CROSS JOIN generate_series(0,5) n ON CONFLICT DO NOTHING;
    INSERT INTO financial_snapshots(market,symbol,data,fetched_at)
      VALUES('US','ZZZ','{"market":"US","unit":"USD","years":[{"year":2025,"assets":50000,"netIncome":5000}]}','2026-12-02T11:59Z'),
            ('US','TEST','{"market":"US","unit":"USD","years":[{"year":2025,"assets":20000}]}','2026-12-04T11:59Z');`);
  const revised=await saveStrategy('US',latest.version,liquid);
  assert.deepEqual((await getStrategy('US')).settings.scoring,liquid.scoring);
  assert.equal((await getStrategy('KR')).settings.limit,10);
  const liquidView=await previewStrategy('US',revised.settings);
  assert.equal(liquidView.input.inputs[0].symbol,'ZZZ','가중치 선별 전에 1개로 자르면 안 됨');
  assert.equal(liquidView.input.selection.coverage.size,1,'미래 수집 자료 제외');
  assert.equal(liquidView.input.selection.coverage.financial,1);
  assert.equal(liquidView.input.inputs[0].selection.score,100);
  const newsView=await previewStrategy('US',{...liquid,scoring:{...liquid.scoring,weights:{...liquid.scoring.weights,liquidity:0,news:1}}});
  assert.equal(newsView.input.inputs[0].symbol,'TEST');
  assert.equal(newsView.input.articles[0].id,'SBH-older');
  const filtered=await previewStrategy('US',{...liquid,rules:[{field:'close',op:'lt',value:120}]});
  assert.equal(filtered.input.inputs[0].symbol,'TEST');
  assert.equal(filtered.input.selection.eligible,1);
  // A sell-only decision still explains why buying was skipped, regardless of stray model text on the sell side.
  mock.timers.setTime(+new Date('2026-12-04T12:00Z'));
  await db.query("INSERT INTO valuations(as_of,holdings,account_details) VALUES ('2026-12-04T11:59Z',$1,$2)",
    [JSON.stringify([{market:'US',symbol:'ZZZ',quantity:1}]), JSON.stringify({cash:{USD:0}})]);
  const next = await previewStrategy('US', revised.settings);
  const sale = {...expectedPick, side:'sell'};
  assert.deepEqual(await planSession(key, 'US', next.day, reply([sale], '', reasons, next)), {picks:1});
  const salePlan = (await db.query('SELECT value FROM worker_state WHERE key=$1', ['plan-US-' + next.day])).rows[0].value;
  assert.deepEqual([salePlan.proposedBuys, salePlan.proposedSells], [0,1]);
  assert.deepEqual(salePlan.holdReasons, {buy:reasons.buy, sell:''});
} finally {
  mock.timers.reset();
  await db.end();
}
