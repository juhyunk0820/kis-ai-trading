import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { db, initDb } from '../../src/db.ts';
import { getStrategy, StrategyError } from '../../src/strategy-settings.ts';
import { previewStrategy, testStrategyDecision } from '../../src/strategy.ts';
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
  assert.deepEqual(preview.input.articles.map(a => [a.id,a.source,a.symbols]), [['SBH-older','SBHNews',['TEST']]]);
  const key = { model: 'local-model', apiKey: 'local-synthetic' };
  const expectedPick = { ref: 'S1', side: 'buy', quantity: 1, limitPct: 0, reason: '합성 판정' };
  function reply(picks) {
    return async (url, init) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const posted = JSON.parse(init.body);
      assert.equal(posted.instructions, preview.instructions);
      assert.deepEqual(JSON.parse(posted.input), preview.input);
      assert.equal(posted.model, key.model);
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ picks }) }] }],
      });
    };
  }
  const result = await testStrategyDecision('US', draft, key, reply([expectedPick]));
  assert.equal(result.simulated, false);
  assert.deepEqual(result.picks, [
    { ...expectedPick, company: '합성 테스트 회사', symbol: 'TEST', price: 100 },
  ]);
  assert.deepEqual((await testStrategyDecision('US', draft, key, reply([]))).picks, []);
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
} finally {
  mock.timers.reset();
  await db.end();
}
