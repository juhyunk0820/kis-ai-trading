import assert from 'node:assert/strict';
import { db, initDb, transaction } from '../../src/db.ts';
import { axAction } from '../../src/ax-registry.ts';
import { planSchedule } from '../../src/schedule-strategy.ts';
import { generateSignals } from '../../src/signals.ts';
import { listIntents } from '../../src/adoption.ts';
import { routeDay } from '../../src/intent-router.ts';
import { createStrategy, readStrategy, updateStrategy } from '../../src/strategy-lab.ts';
import { adoptStrategy } from '../../src/adoption.ts';

assert.match(process.argv[2], /^test_sched_[0-9a-f]{32}$/);
try {
  await initDb();
  const days = [];
  for (let d = new Date(Date.now() - 86400000); days.length < 100; d = new Date(d.valueOf() - 86400000))
    if (d.getUTCDay() % 6) days.unshift(d.toISOString().slice(0, 10));
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES ('KR','005930','KOSPI','삼성전자')`);
  const bar = (day) => db.query('INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES($1,$2,$3,50000,50000,50000,50000,1000)', ['KR', '005930', day]);
  for (const day of days) await bar(day);
  const valuation = (holdings) => db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,account_details) VALUES(now(),10000000,10000000,1,$1,$2)`,
    [JSON.stringify(holdings), JSON.stringify({ cash: { KRW: 10000000 } })]);
  await valuation([]);

  const start = axAction('strategy_schedule_start');
  const ctx = { mode: 'paper', owner: true, now: () => new Date() };
  // The card says what will happen; nothing is stored yet. Bad input is refused with a sentence.
  assert.match(await start.draft({ market: 'KR', symbol: '005930', every: 'day', budgetPct: 1.5 }, ctx), /하나만/);
  assert.match(await start.draft({ market: 'KR', symbol: '999999', every: 'day', shares: 1, budgetPct: 1.5 }, ctx), /종목 마스터/);
  assert.match(await start.draft({ market: 'KR', symbol: '005930', every: 'day', shares: 1, budgetPct: 0.2 }, ctx), /한 번 매수분/);
  const input = { market: 'KR', symbol: '005930', every: 'day', shares: 1, budgetPct: 1.5 };
  assert.match(await planSchedule(input, new Date('2027-11-17T09:00Z')), /첫 매수일.*미확정/);
  const card = await start.draft(input, ctx);
  assert.equal(card.title, '정기 매수 · 삼성전자 매 거래일 개장 때 1주');
  assert.match(card.description, /삼성전자\(005930\) 매 거래일 개장 때 1주 매수합니다.*전날 종가 \+2%.*기준 51,000원\)라 한 번에 51,000원 이하.*팔지 않고 모읍니다.*150,000원/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM strategies')).rows[0].n, 0);

  // Approving makes the strategy, records a backtest, switches it on, adopts it (자동) and writes the next session's buy.
  const said = await start.execute(input, { ...ctx, cardId: 'x' });
  assert.match(said, /자동으로 채택했습니다\(예산 1.5%\).*1주 매수 의도/);
  const { rows: [{ id }] } = await db.query('SELECT id::text FROM strategies');
  const s = await readStrategy(db, id);
  assert.deepEqual([s.status, s.signalSymbols, s.rules.schedule, s.allocation.mode], ['signal', ['005930'], { every: 'day', shares: 1 }, 'auto']);
  assert.equal(s.runs.length, 1, 'a result card is kept');
  let [intent] = await listIntents(db);
  assert.deepEqual([intent.side, intent.quantity, intent.weightPct, intent.mode], ['buy', 1, null, 'auto']);
  const sig = (await db.query('SELECT quantity,limit_price::float8 AS price,reason FROM signals')).rows[0];
  assert.deepEqual([sig.quantity, sig.price], [1, 51000]);
  assert.match(sig.reason, /정기 매수 · 매 거래일 개장 때 1주/);

  // Routed on its day: an autonomous candidate for exactly one share.
  const fill = async (day) => {
    assert.deepEqual(await routeDay('KR', day), { routed: 1, proposed: 0, held: 0 });
    const [i] = await listIntents(db);
    const c = (await db.query('SELECT quantity,price::float8,origin,source FROM candidates WHERE id=$1', [i.candidateId])).rows[0];
    assert.deepEqual(c, { quantity: 1, price: 51000, origin: 'strategy', source: 'adopted' });
    await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date)
      VALUES($1,$2,'KR','005930','KOSPI','buy',1,51000,1,50000,'filled',$3)`, ['o-' + i.id, i.candidateId, day]);
    return i;
  };
  // The next session: that day's bar closes and, though the strategy now holds a share, it buys again.
  const next = async (day, held) => {
    await bar(day);
    await valuation([{ market: 'KR', symbol: '005930', quantity: held, averagePrice: 50000, valueKrw: held * 50000 }]);
    assert.equal(await transaction((c) => generateSignals(c, 'KR', new Date(Date.parse(day + 'T08:00:00Z')))), 1);
    [intent] = await listIntents(db);
    assert.equal(intent.bar_day ?? intent.barDay, day);
    return intent.tradingDate;
  };
  let day = intent.tradingDate;
  await fill(day);
  day = await next(day, 1);
  await fill(day);
  // Budget 1.5% of 10,000,000 = 150,000원; two shares cost 100,000원, so a third 51,000원 buy waits as a proposal.
  day = await next(day, 2);
  assert.deepEqual(await routeDay('KR', day), { routed: 0, proposed: 1, held: 0 });
  [intent] = await listIntents(db);
  assert.match(intent.note, /전략 예산 1.5%를 다 썼습니다/);

  // A scorecard never pauses a schedule, and the lab can switch it on without the low-grade confirmation.
  await db.query(`UPDATE backtest_runs SET grade='F'`);
  await transaction((c) => updateStrategy(c, id, { status: 'paused' }));
  await transaction((c) => updateStrategy(c, id, { status: 'signal' }));

  // A routed buy that was not sent yet: stopping cancels it and the send path no longer takes it.
  day = await next(day, 2);
  await db.query(`UPDATE strategy_allocations SET budget_pct=5`);
  assert.deepEqual(await routeDay('KR', day), { routed: 1, proposed: 0, held: 0 });
  const [waiting, budgetHeld] = await listIntents(db);
  assert.equal(budgetHeld.status, 'proposed');
  // The owner accepts the earlier over-budget proposal; stopping still keeps it from going out.
  await db.query(`UPDATE order_proposals SET status='accepted' WHERE candidate_id=$1`, [budgetHeld.candidateId]);
  const sendable = (id) => db.query(`SELECT c.id FROM candidates c LEFT JOIN order_proposals p ON p.candidate_id=c.id WHERE c.id=$1
    AND (p.candidate_id IS NULL OR p.status='accepted')
    AND (c.source IS DISTINCT FROM 'adopted' OR (NOT EXISTS(SELECT 1 FROM strategy_intents i WHERE i.candidate_id=c.id AND i.status='cancelled')
    AND EXISTS(SELECT 1 FROM strategy_allocations s WHERE s.strategy_id=c.strategy_id AND s.adopted_at<=c.created_at)))`, [id]);
  assert.equal((await sendable(waiting.candidateId)).rowCount, 1);
  assert.equal((await sendable(budgetHeld.candidateId)).rowCount, 1);

  // Stopping: adoption off, signal off, nothing sold.
  const stop = axAction('strategy_stop');
  assert.match((await stop.draft({ strategyId: id }, ctx)).description, /이미 보유한 종목은 그대로/);
  assert.match(await stop.execute({ strategyId: id }, { ...ctx, cardId: 'y' }), /멈췄습니다.*2건을 취소/);
  assert.equal((await sendable(waiting.candidateId)).rowCount, 0, 'the unsent candidate is not sent any more');
  assert.equal((await sendable(budgetHeld.candidateId)).rowCount, 0, 'an accepted proposal of a stopped strategy is not sent either');
  assert.deepEqual((await listIntents(db, { strategyId: id })).slice(0, 2).map((x) => x.status), ['cancelled', 'cancelled']);
  assert.equal((await db.query(`SELECT status FROM order_proposals WHERE candidate_id=$1`, [budgetHeld.candidateId])).rows[0].status, 'dismissed');
  // Adopting it again does not bring the cancelled candidates back.
  await transaction((c) => updateStrategy(c, id, { status: 'signal' }));
  await transaction((c) => adoptStrategy(c, id, { mode: 'auto', budgetPct: 5, maxPositions: 1 }));
  assert.equal((await sendable(waiting.candidateId)).rowCount, 0, 're-adoption does not revive a cancelled candidate');
  const { unadoptStrategy: undo } = await import('../../src/adoption.ts');
  await transaction((c) => undo(c, id));
  await transaction((c) => updateStrategy(c, id, { status: 'paused' }));
  const after = await readStrategy(db, id);
  assert.deepEqual([after.status, after.allocation], ['paused', null]);

  // The read tool shows it.
  const { axTool } = await import('../../src/ax-registry.ts');
  const list = await axTool('strategies_mine').run({}, ctx);
  assert.equal(list[0].schedule, '매 거래일 개장 때 1주');

  // The lab path: switched on first (the signal is waiting), adopted afterwards: that waiting signal becomes the first intent.
  const rules = { version: 1, market: 'KR', entry: {}, exit: {}, positionPct: 100, schedule: { every: 'day', shares: 2 } };
  const lab = await transaction((c) => createStrategy(c, { name: '화면 정기 매수', market: 'KR', rules }));
  await transaction((c) => updateStrategy(c, lab.id, { status: 'signal', signalSymbols: ['005930'] }));
  assert.equal(await transaction((c) => generateSignals(c, 'KR', new Date(Date.parse(day + 'T08:00:00Z')), lab.id)), 1);
  assert.equal((await listIntents(db, { strategyId: lab.id })).length, 0);
  await transaction((c) => adoptStrategy(c, lab.id, { mode: 'auto', budgetPct: 5, maxPositions: 1 }));
  const [first] = await listIntents(db, { strategyId: lab.id });
  assert.deepEqual([first.side, first.quantity, first.status], ['buy', 2, 'new']);
  // Unadopted before routing and adopted again: the same waiting purchase comes back.
  const { unadoptStrategy } = await import('../../src/adoption.ts');
  await transaction((c) => unadoptStrategy(c, lab.id));
  assert.equal((await listIntents(db, { strategyId: lab.id }))[0].status, 'cancelled');
  await transaction((c) => adoptStrategy(c, lab.id, { mode: 'auto', budgetPct: 5, maxPositions: 1 }));
  const again = await listIntents(db, { strategyId: lab.id });
  assert.deepEqual(again.map((x) => [x.id, x.status]), [[first.id, 'new']]);

  // Stop racing a send: the send claim holds the settings lock until its order row exists, so the stop waits and leaves the sent intent alone.
  assert.deepEqual(await routeDay('KR', first.tradingDate), { routed: 1, proposed: 0, held: 0 });
  const [routed] = await listIntents(db, { strategyId: lab.id });
  // The owner had accepted it as a proposal: acceptance does not carry it past the stop either.
  await db.query(`INSERT INTO order_proposals(candidate_id,code,reason,status,decided_at) VALUES($1,'budget','시험','accepted',now())`, [routed.candidateId]);
  const sender = await db.connect();
  let stopped;
  try {
    await sender.query('BEGIN');
    await sender.query('SELECT 1 FROM settings FOR UPDATE');
    stopped = transaction((c) => unadoptStrategy(c, lab.id));
    const early = await Promise.race([stopped.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 300))]);
    assert.equal(early, 'waiting', 'stop waits for the send claim');
    await sender.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date)
      VALUES('o-race',$1,'KR','005930','KOSPI','buy',2,51000,0,0,'sending',$2)`, [routed.candidateId, routed.tradingDate]);
    await sender.query('COMMIT');
  } finally { sender.release(); }
  assert.equal((await stopped).cancelled, 0);
  assert.equal((await listIntents(db, { strategyId: lab.id }))[0].status, 'routed', 'an intent whose order went out is not cancelled');
  // The send then fails its own check (not_sent) after the stop: adopting again does not make that old candidate sendable.
  await db.query(`UPDATE orders SET status='not_sent' WHERE id='o-race'`);
  await transaction((c) => updateStrategy(c, lab.id, { status: 'signal' }));
  await transaction((c) => adoptStrategy(c, lab.id, { mode: 'auto', budgetPct: 5, maxPositions: 1 }));
  assert.equal((await sendable(routed.candidateId)).rowCount, 0, 'a candidate from an earlier adoption stays out');
  // Through the real send path: the session skips it; the same candidate under an allocation older than itself does go out.
  const { tradeSession } = await import('../../src/execution.ts');
  await db.query('UPDATE settings SET running=true');
  let sends = 0;
  const at = new Date(routed.tradingDate + 'T01:10:00Z');
  const gw = {
    async buyableQuantity() { return 10; },
    async quote() { return { market: 'KR', symbol: '005930', currency: 'KRW', price: 50000, kind: 'snapshot', receivedAt: at.toISOString(), sourceTime: null }; },
    async order() { sends++; return { brokerOrderId: 'B' + sends, branch: '01' }; },
  };
  assert.equal((await db.query('SELECT status FROM order_proposals WHERE candidate_id=$1', [routed.candidateId])).rows[0].status, 'accepted');
  const approve = () => db.query('INSERT INTO live_approvals(candidate_id,expires_at) VALUES($1,$2)', [routed.candidateId,new Date(+at+60000)]);
  await approve();
  await tradeSession(gw, 'paper', 'KR', routed.tradingDate, () => at);
  assert.equal(sends, 0, 'tradeSession does not retry a not_sent order of a stopped-and-readopted strategy');
  await db.query(`UPDATE strategy_allocations SET adopted_at='2000-01-01' WHERE strategy_id=$1`, [lab.id]);
  await db.query('DELETE FROM live_approvals WHERE candidate_id=$1',[routed.candidateId]);
  await tradeSession(gw, 'paper', 'KR', routed.tradingDate, () => at);
  assert.equal(sends, 0, 'an accepted proposal alone cannot substitute for an active approval');
  await approve();
  const holds = await tradeSession(gw, 'paper', 'KR', routed.tradingDate, () => at);
  assert.equal(sends, 1, 'control: the same path sends it when the adoption predates it ' + JSON.stringify(holds));
  await db.query(`UPDATE settings SET running=false`);
  await transaction((c) => unadoptStrategy(c, lab.id));

  // Switching on with new rules is judged by the rules being saved: dropping the schedule of an F-graded strategy needs the confirmation.
  await db.query(`INSERT INTO backtest_runs(strategy_id,version,symbol,from_day,to_day,test_share,costs,grade,score,summary,result)
    SELECT $1,1,symbol,from_day,to_day,test_share,costs,'F',0,summary,result FROM backtest_runs LIMIT 1`, [lab.id]);
  await transaction((c) => updateStrategy(c, lab.id, { status: 'paused' }));
  const plainRules = { version: 1, market: 'KR', entry: { all: [{ left: { ind: 'close' }, op: '>', right: { value: 1 } }] }, exit: {}, stopLossPct: 5 };
  await assert.rejects(transaction((c) => updateStrategy(c, lab.id, { status: 'signal', rules: plainRules, expectedVersion: 1 })), /신뢰도가 F/);
} finally {
  await db.end();
}
