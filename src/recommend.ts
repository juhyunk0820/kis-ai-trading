// 추천 전략: every week, market signals are combined with exit rules and tested on baskets of large stocks. A combination
// becomes a recommended strategy only if it made money in both the training and the validation period, traded often
// enough, and earned more per unit of drawdown than simply holding the basket. After promotion its real performance is
// tracked separately and it is demoted automatically when it stops working. Recommendations never trade by themselves.
import type { PoolClient } from 'pg';
import { atomic, db } from './db.ts';
import { defaultCosts, initialCapital, simulate, type Bar, type Condition, type Rules, type Trade } from './backtest.ts';
import { createStrategy } from './strategy-lab.ts';
import { isoWeek } from './weekly-review.ts';
import { lastClosedSession, marketClock } from './market-calendar.ts';
import { recordEvent } from './events.ts';
import { signalKinds } from './market-signals.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
const close = { ind: 'close' } as const;
const cond = (left: Condition['left'], op: Condition['op'], right: Condition['right']): Condition => ({ left, op, right });

/** Entry rules for the buy-side market signals, written in the backtest rule language so a recommendation runs like any strategy. */
export const entries: Record<string, Condition[]> = {
  breakout20: [cond(close, '>', { ind: 'highest', period: 20 })],
  high52: [cond(close, '>', { ind: 'highest', period: 250 })],
  golden_cross: [cond({ ind: 'sma', period: 20 }, 'crossAbove', { ind: 'sma', period: 60 })],
  volume_surge: [cond({ ind: 'volumeRatio', period: 20 }, '>=', { value: 3 }), cond(close, '>', { ind: 'open' })],
  rsi_rebound: [cond({ ind: 'rsi', period: 14 }, 'crossAbove', { value: 30 })],
};
export const filters: Record<string, { label: string; all: Condition[] }> = {
  none: { label: '', all: [] },
  trend: { label: '60일선 위', all: [cond(close, '>', { ind: 'sma', period: 60 })] },
};
export const exits: Record<string, { label: string; rules: Pick<Rules, 'exit' | 'stopLossPct' | 'takeProfitPct' | 'maxHoldDays'> }> = {
  short: { label: '손절 5% · 익절 10% · 최대 10일', rules: { exit: {}, stopLossPct: 5, takeProfitPct: 10, maxHoldDays: 10 } },
  long: { label: '손절 8% · 익절 20% · 최대 40일', rules: { exit: {}, stopLossPct: 8, takeProfitPct: 20, maxHoldDays: 40 } },
  trend: { label: '20일선 이탈 시 매도 · 손절 8%', rules: { exit: { any: [cond(close, 'crossBelow', { ind: 'sma', period: 20 })] }, stopLossPct: 8, takeProfitPct: null, maxHoldDays: null } },
  week: { label: '5일 보유 · 손절 7%', rules: { exit: {}, stopLossPct: 7, takeProfitPct: null, maxHoldDays: 5 } },
};
export type Combo = { kind: string; filter: string; exit: string };
export const combos: Combo[] = Object.keys(entries).flatMap((kind) => Object.keys(filters).flatMap((filter) => Object.keys(exits).map((exit) => ({ kind, filter, exit }))));
export function comboRules(market: Market, c: Combo): Rules {
  return { version: 1, market, entry: { all: [...entries[c.kind], ...filters[c.filter].all] }, ...exits[c.exit].rules, positionPct: 100 };
}
export const comboName = (c: Combo) => [signalKinds[c.kind as keyof typeof signalKinds].label, filters[c.filter].label, exits[c.exit].label].filter(Boolean).join(' · ');

// ---------- baskets ----------
export type Basket = { id: string; label: string; market: Market; symbols: string[] };
const minBars = 750; // about three years: a training and a validation period of more than a year each
export async function baskets(market: Market, c: Client = db): Promise<{ baskets: Basket[]; waiting: { id: string; label: string; ready: number; need: number }[] }> {
  const defs: { id: string; label: string; size: number; need: number; where: string; order: string }[] = market === 'KR'
    ? [{ id: 'KOSPI50', label: '코스피 대형 50', size: 50, need: 30, where: "i.exchange='KOSPI'", order: 'm.market_cap_krw DESC NULLS LAST' },
      { id: 'KOSDAQ30', label: '코스닥 대형 30', size: 30, need: 20, where: "i.exchange='KOSDAQ'", order: 'm.market_cap_krw DESC NULLS LAST' }]
    // US masters have no market cap: the most traded names over the last 60 days stand in for the large caps.
    : [{ id: 'US50', label: '미국 거래대금 상위 50', size: 50, need: 30, where: 'true', order: 'v.value DESC NULLS LAST' }];
  const out: Basket[] = [], waiting: { id: string; label: string; ready: number; need: number }[] = [];
  for (const d of defs) {
    const { rows } = await c.query<{ symbol: string; n: number }>(
      `SELECT i.symbol,(SELECT count(*)::int FROM daily_prices p WHERE p.market=i.market AND p.symbol=i.symbol) AS n
       FROM instruments i LEFT JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol
       LEFT JOIN LATERAL (SELECT avg(close*volume) AS value FROM (SELECT close,volume FROM daily_prices p WHERE p.market=i.market AND p.symbol=i.symbol
         ORDER BY day DESC LIMIT 60) x) v ON true
       WHERE i.market=$1 AND i.active AND ${d.where} ORDER BY ${d.order}, i.symbol LIMIT $2`, [market, d.size]);
    const ready = rows.filter((r) => r.n >= minBars).map((r) => r.symbol);
    if (ready.length >= d.need) out.push({ id: d.id, label: d.label, market, symbols: ready });
    else waiting.push({ id: d.id, label: d.label, ready: ready.length, need: d.need });
  }
  return { baskets: out, waiting };
}

// ---------- basket portfolio test ----------
export type Part = { returnPct: number; maxDrawdownPct: number; trades: number; winRatePct: number | null };
export type BasketResult = {
  from: string; split: string; to: string; symbols: number; trades: number;
  train: Part; validate: Part; hold: { train: Part; validate: Part };
  ratio: { strategy: number; hold: number }; checks: { label: string; pass: boolean; detail: string }[]; passed: boolean;
  equity: { day: string; s: number; h: number }[];
};
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Return and drawdown of a value series between two indexes (inclusive). */
function part(values: number[], from: number, to: number) {
  let peak = values[from], mdd = 0;
  for (let i = from; i <= to; i++) { peak = Math.max(peak, values[i]); mdd = Math.min(mdd, values[i] / peak - 1); }
  return { returnPct: r2((values[to] / values[from] - 1) * 100), maxDrawdownPct: r2(mdd * 100) };
}
const tradeStats = (list: Trade[]) => ({ trades: list.length, winRatePct: list.length ? r2((list.filter((t) => t.pnl > 0).length / list.length) * 100) : null });
/** Return per unit of drawdown, the comparison with holding: a timing strategy that sits in cash half the time is judged fairly. */
const perRisk = (p: Pick<Part, 'returnPct' | 'maxDrawdownPct'>) => r2(p.returnPct / Math.max(5, -p.maxDrawdownPct));

/**
 * Equal sleeves, one per symbol, each running the rules on its own bars; the portfolio is their sum. Holding is the same
 * sleeves bought at their first close. The last 40% of the calendar span is the validation period.
 */
export function basketTest(series: Bar[][], rules: Rules, testShare = 0.4): BasketResult | null {
  const usable = series.filter((b) => b.length >= 60);
  if (!usable.length) return null;
  const sleeve = initialCapital[rules.market] / usable.length;
  const runs = usable.map((bars) => simulate(bars, rules, defaultCosts[rules.market], sleeve));
  const days = [...new Set(usable.flatMap((b) => b.map((x) => x.day)))].sort();
  const s = new Array(days.length).fill(0), h = new Array(days.length).fill(0);
  for (const run of runs) {
    let k = 0, eq = sleeve, hold = sleeve;
    for (let i = 0; i < days.length; i++) {
      while (k < run.equity.length && run.equity[k].day <= days[i]) { eq = run.equity[k].equity; hold = run.equity[k].hold; k++; }
      s[i] += eq; h[i] += hold;
    }
  }
  const first = Date.parse(days[0]), last = Date.parse(days.at(-1)!);
  const splitDay = new Date(first + (last - first) * (1 - testShare)).toISOString().slice(0, 10);
  const at = Math.max(1, days.findIndex((d) => d >= splitDay));
  const trades = runs.flatMap((r) => r.trades);
  const inTrain = trades.filter((t) => t.entryDay < days[at]), inTest = trades.filter((t) => t.entryDay >= days[at]);
  const train = { ...part(s, 0, at), ...tradeStats(inTrain) }, validate = { ...part(s, at, days.length - 1), ...tradeStats(inTest) };
  const hold = { train: { ...part(h, 0, at), trades: 0, winRatePct: null }, validate: { ...part(h, at, days.length - 1), trades: 0, winRatePct: null } };
  const ratio = { strategy: perRisk(validate), hold: perRisk(hold.validate) };
  const checks = [
    { label: '거래 수', pass: trades.length >= 30 && inTest.length >= 10, detail: '전체 ' + trades.length + '회 · 검증 ' + inTest.length + '회 (30회·10회 이상)' },
    { label: '학습 구간', pass: train.returnPct > 0, detail: '학습 ' + train.returnPct + '%' },
    { label: '검증 구간', pass: validate.returnPct > 0, detail: '검증 ' + validate.returnPct + '%' },
    { label: '단순 보유 대비', pass: ratio.strategy > ratio.hold,
      detail: '낙폭 대비 수익 ' + ratio.strategy + ' vs 보유 ' + ratio.hold + ' (검증 수익 ' + validate.returnPct + '% · 보유 ' + hold.validate.returnPct + '%)' },
  ];
  const step = Math.max(1, Math.ceil(days.length / 160));
  const equity = days.map((day, i) => ({ day, s: r2(s[i] / s[0] * 100), h: r2(h[i] / h[0] * 100) })).filter((_, i) => i % step === 0 || i === days.length - 1);
  return { from: days[0], split: days[at], to: days.at(-1)!, symbols: usable.length, trades: trades.length, train, validate, hold, ratio,
    checks, passed: checks.every((c) => c.pass), equity };
}

/** The same rules measured from the promotion day on: what following the recommendation would have done. */
export function sinceTest(series: Bar[][], rules: Rules, since: string) {
  const usable = series.filter((b) => b.length >= 60 && b.at(-1)!.day > since);
  if (!usable.length) return null;
  const sleeve = initialCapital[rules.market] / usable.length;
  let start = 0, end = 0, holdStart = 0, holdEnd = 0;
  const trades: Trade[] = [];
  for (const bars of usable) {
    // Every sleeve starts in cash on the promotion day: earlier bars only warm up the indicators, so a position opened
    // before promotion and its profits never enter the follower's result or change the sleeve weights.
    const first = bars.findIndex((b) => b.day > since);
    const run = simulate(bars, rules, defaultCosts[rules.market], sleeve, first);
    const from = run.equity[first - 1] ?? run.equity[0];
    start += sleeve; holdStart += from.hold; end += run.equity.at(-1)!.equity; holdEnd += run.equity.at(-1)!.hold;
    trades.push(...run.trades);
  }
  return { since, trades: trades.length, winRatePct: tradeStats(trades).winRatePct,
    returnPct: r2((end / start - 1) * 100), holdPct: r2((holdEnd / holdStart - 1) * 100) };
}

// ---------- weekly run ----------
const perBasket = 3;
type Choice = { combo: Combo; result: BasketResult; score: number };
/** Best passing combination per entry signal, then the top few by how much better than holding they did per unit of risk. */
export function choose(tested: { combo: Combo; result: BasketResult | null }[], limit = perBasket): Choice[] {
  const best = new Map<string, Choice>();
  for (const t of tested) {
    if (!t.result?.passed) continue;
    const score = r2(t.result.ratio.strategy - t.result.ratio.hold);
    const prior = best.get(t.combo.kind);
    if (!prior || score > prior.score) best.set(t.combo.kind, { combo: t.combo, result: t.result, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
const keyOf = (basket: string, c: Combo) => [basket, c.kind, c.filter, c.exit].join(':');
const comboOf = (key: string): Combo => { const [, kind, filter, exit] = key.split(':'); return { kind, filter, exit }; };
async function loadSeries(c: Client, market: Market, symbols: string[], from: string) {
  const { rows } = await c.query<{ symbol: string; day: string; open: number | null; high: number | null; low: number | null; close: number; volume: number | null }>(
    `SELECT symbol,day::text,open::float8,high::float8,low::float8,close::float8,volume::float8 FROM daily_prices
     WHERE market=$1 AND symbol=ANY($2::text[]) AND day>=$3::date ORDER BY symbol,day`, [market, symbols, from]);
  const by = new Map<string, Bar[]>();
  for (const r of rows) {
    const list = by.get(r.symbol) ?? []; if (!by.has(r.symbol)) by.set(r.symbol, list);
    list.push({ day: r.day, open: r.open ?? r.close, high: Math.max(r.high ?? r.close, r.close), low: Math.min(r.low ?? r.close, r.close), close: r.close, volume: r.volume });
  }
  return symbols.map((s) => by.get(s) ?? []);
}
const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Tests every combination on every ready basket of a market, updates the active recommendations (demoting the ones that
 * failed two weeks running or lag holding since promotion) and promotes new winners.
 */
export async function runRecommendations(market: Market, now = new Date(), c: Client = db,
  tests: { basket: typeof basketTest; since: typeof sinceTest } = { basket: basketTest, since: sinceTest }) {
  const day = lastClosedSession(market, now)?.date ?? now.toISOString().slice(0, 10);
  const from = new Date(day + 'T00:00:00Z'); from.setUTCFullYear(from.getUTCFullYear() - 5);
  const { baskets: ready, waiting } = await baskets(market, c);
  const summary = { market, day, baskets: [] as { id: string; label: string; symbols: number; tested: number; passed: number }[], waiting,
    promoted: [] as string[], demoted: [] as string[] };
  const active = (await c.query<{ key: string; strategy_id: string; promoted_at: string; fails: number; fail_week: string | null; basket: string; edited: boolean }>(
    `SELECT r.key,r.strategy_id::text,r.promoted_at::text,r.fails,r.fail_week,r.basket,
       (SELECT v.rules FROM strategy_versions v WHERE v.strategy_id=r.strategy_id ORDER BY v.version DESC LIMIT 1)
         IS DISTINCT FROM (SELECT v.rules FROM strategy_versions v WHERE v.strategy_id=r.strategy_id AND v.version=r.version) AS edited
     FROM recommended_strategies r WHERE r.market=$1 AND r.status='active'`, [market])).rows;
  const week = isoWeek(day);
  for (const basket of ready) {
    const series = await loadSeries(c, market, basket.symbols, from.toISOString().slice(0, 10));
    const tested: { combo: Combo; result: BasketResult | null }[] = [];
    for (const combo of combos) { tested.push({ combo, result: tests.basket(series, comboRules(market, combo)) }); await yieldLoop(); }
    summary.baskets.push({ id: basket.id, label: basket.label, symbols: basket.symbols.length, tested: tested.length, passed: tested.filter((t) => t.result?.passed).length });
    const byKey = new Map(tested.map((t) => [keyOf(basket.id, t.combo), t.result]));
    // 1. Re-check what is already recommended.
    let kept = 0;
    for (const rec of active.filter((a) => a.basket === basket.id)) {
      if (rec.edited) {
        // The owner changed the rules: the tests below are for the original combination, so the recommendation lets go of
        // the strategy (which stays the owner's, still running) instead of judging or pausing rules it no longer describes.
        await c.query(`UPDATE recommended_strategies SET status='demoted',demoted_at=now(),last_run=$2::date,updated_at=now(),
          demote_reason='오너가 규칙을 고쳐 추천에서 분리했습니다. 고친 전략은 내 전략으로 계속 씁니다.' WHERE key=$1`, [rec.key, day]);
        summary.demoted.push(rec.key);
        continue;
      }
      const result = byKey.get(rec.key) ?? null;
      const since = tests.since(series, comboRules(market, comboOf(rec.key)), rec.promoted_at.slice(0, 10));
      // A failing week counts once: running the test again in the same week refreshes results without advancing the streak.
      const failed = !result?.passed;
      const fails = !failed ? 0 : rec.fail_week === week ? rec.fails : rec.fails + 1;
      const reason = fails >= 2 ? '검증 기준을 2주 연속 통과하지 못했습니다.'
        : since && since.trades >= 10 && since.returnPct < since.holdPct - 5 ? '추천 뒤 단순 보유보다 5%p 넘게 뒤처졌습니다(' + since.returnPct + '% vs ' + since.holdPct + '%).'
        : since && since.trades >= 5 && since.returnPct <= -10 ? '추천 뒤 손실이 10%를 넘었습니다(' + since.returnPct + '%).' : null;
      // Demotion and the pause of its signals commit together, so a failed pause leaves the recommendation active to retry.
      await atomic(c, async (u) => {
        await u.query(`UPDATE recommended_strategies SET result=coalesce($2,result),since=$3,fails=$4,fail_week=$5,last_run=$6::date,updated_at=now()
          ${reason ? ",status='demoted',demoted_at=now(),demote_reason=$7" : ''} WHERE key=$1`,
          [rec.key, result && JSON.stringify(result), since && JSON.stringify(since), fails, failed ? week : null, day, ...(reason ? [reason] : [])]);
        if (!reason) return;
        // A demoted strategy stops producing rule-strategy signals; the owner can switch it back on.
        const paused = (await u.query(`UPDATE strategies SET status='paused',updated_at=now() WHERE id=$1 AND status='signal' RETURNING id`, [rec.strategy_id])).rowCount;
        await recordEvent({ kind: 'strategy.demoted', severity: 'notice', market, subject: 'strategy:' + rec.strategy_id,
          title: '추천 전략 강등: ' + comboName(comboOf(rec.key)), body: basket.label + ' · ' + reason + (paused ? ' 켜져 있던 시그널은 일시정지했습니다.' : ''),
          data: { key: rec.key, strategyId: rec.strategy_id, reason, since }, dedupe: 'demote:' + rec.key + ':' + day }, u);
      });
      if (reason) summary.demoted.push(rec.key); else kept++;
    }
    // 2. Promote new winners up to the basket's limit. A combination demoted in the last 8 weeks waits.
    const blocked = new Set((await c.query<{ key: string }>(
      `SELECT key FROM recommended_strategies WHERE market=$1 AND (status='active' OR demoted_at>now()-interval '56 days')`, [market])).rows.map((r) => r.key));
    for (const pick of choose(tested, perBasket + 2)) {
      if (kept >= perBasket) break;
      const key = keyOf(basket.id, pick.combo);
      if (blocked.has(key)) continue;
      const name = '[추천] ' + comboName(pick.combo);
      // Reuse the earlier strategy only while its rules are still the recommended ones; an owner-edited one stays the owner's.
      const known = (await c.query<{ strategy_id: string }>(
        `SELECT r.strategy_id::text FROM recommended_strategies r WHERE r.key=$1 AND
           (SELECT v.rules FROM strategy_versions v WHERE v.strategy_id=r.strategy_id ORDER BY v.version DESC LIMIT 1)
             = (SELECT v.rules FROM strategy_versions v WHERE v.strategy_id=r.strategy_id AND v.version=r.version)`, [key])).rows[0];
      const strategyId = known?.strategy_id ?? (await createStrategy(c, { name: name.slice(0, 80), market, source: 'ai', rules: comboRules(market, pick.combo),
        prompt: basket.label + '에서 매주 자동 검증한 추천 전략입니다. 진입: ' + signalKinds[pick.combo.kind as keyof typeof signalKinds].label +
          (filters[pick.combo.filter].label ? ' + ' + filters[pick.combo.filter].label : '') + '. 청산: ' + exits[pick.combo.exit].label + '.' })).id;
      await c.query(`INSERT INTO recommended_strategies(key,market,basket,basket_label,strategy_id,version,status,promoted_at,last_run,fails,result,since,updated_at)
        VALUES($1,$2,$3,$4,$5,(SELECT max(version) FROM strategy_versions WHERE strategy_id=$5),'active',now(),$6::date,0,$7,NULL,now())
        ON CONFLICT(key) DO UPDATE SET strategy_id=excluded.strategy_id,version=excluded.version,status='active',promoted_at=now(),demoted_at=NULL,demote_reason=NULL,
          last_run=excluded.last_run,fails=0,fail_week=NULL,result=excluded.result,since=NULL,updated_at=now()`,
        [key, market, basket.id, basket.label, strategyId, day, JSON.stringify(pick.result)]);
      summary.promoted.push(key); kept++;
      await recordEvent({ kind: 'strategy.recommended', severity: 'notice', market, subject: 'strategy:' + strategyId,
        title: '새 추천 전략: ' + comboName(pick.combo), body: basket.label + ' · 검증 ' + pick.result.validate.returnPct + '% (보유 ' + pick.result.hold.validate.returnPct +
          '%) · 거래 ' + pick.result.trades + '회', data: { key, strategyId, basket: basket.id }, dedupe: 'recommend:' + key + ':' + day }, c);
    }
  }
  await c.query(`INSERT INTO recommend_runs(market,day,summary) VALUES($1,$2::date,$3)`, [market, day, JSON.stringify(summary)]);
  return summary;
}

/** Weekly: once six days have passed since the last run, outside the session. */
export async function recommendTick(now: Date, c: Client = db) {
  for (const market of ['KR', 'US'] as const) {
    const phase = marketClock(market, now).phase;
    if (phase === 'open' || phase === 'unknown') continue;
    const due = (await c.query(`SELECT 1 FROM recommend_runs WHERE market=$1 AND created_at>now()-interval '6 days'`, [market])).rowCount === 0;
    if (due) await runRecommendations(market, now, c);
  }
}

export async function listRecommended(market: Market, c: Client = db) {
  const rows = (await c.query(
    `SELECT r.key,r.basket,r.basket_label AS "basketLabel",r.strategy_id::text AS "strategyId",s.name,s.status AS "strategyStatus",r.status,
       r.promoted_at AS "promotedAt",r.demoted_at AS "demotedAt",r.demote_reason AS "demoteReason",r.last_run::text AS "lastRun",r.fails,r.result,r.since
     FROM recommended_strategies r JOIN strategies s ON s.id=r.strategy_id
     WHERE r.market=$1 AND (r.status='active' OR r.demoted_at>now()-interval '90 days')
     ORDER BY r.status='active' DESC,r.promoted_at DESC`, [market])).rows.map((r) => {
    const combo = comboOf(r.key);
    return { ...r, combo, entry: signalKinds[combo.kind as keyof typeof signalKinds]?.label ?? combo.kind, filter: filters[combo.filter]?.label ?? '', exit: exits[combo.exit]?.label ?? '' };
  });
  const run = (await c.query<{ day: string; created_at: string; summary: Awaited<ReturnType<typeof runRecommendations>> }>(
    'SELECT day::text,created_at,summary FROM recommend_runs WHERE market=$1 ORDER BY created_at DESC LIMIT 1', [market])).rows[0] ?? null;
  const { waiting } = run ? { waiting: run.summary.waiting } : await baskets(market, c);
  return { market, active: rows.filter((r) => r.status === 'active'), demoted: rows.filter((r) => r.status === 'demoted'), lastRun: run, waiting,
    combos: combos.length,
    note: '매주 한 번 장이 닫힌 시간에 신호 ' + Object.keys(entries).length + '종 × 추세 조건 ' + Object.keys(filters).length + '종 × 청산 규칙 ' + Object.keys(exits).length +
      '종을 종목 묶음에서 시험합니다. 학습·검증 두 구간 모두 수익, 거래 30회 이상, 낙폭 대비 수익이 단순 보유보다 높을 때만 추천하고, 추천 뒤 성과가 나빠지면 자동으로 내립니다. 추천 전략은 스스로 주문하지 않습니다.' };
}

const recommendedTool: AxTool<{ market: 'KR' | 'US' }> = {
  name: 'recommended_strategies',
  description: '추천 전략 목록: 매주 시장 신호와 청산 규칙 조합을 종목 묶음에서 검증해 통과한 전략. 학습·검증 구간 성과, 단순 보유 비교, 추천 뒤 실제 성과, 최근 강등 내역과 이유, 데이터가 모자라 검증을 기다리는 묶음을 돌려줍니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, required: ['market'], additionalProperties: false },
  run: async (i) => {
    const d = await listRecommended(i.market);
    const brief = (r: (typeof d.active)[number]) => ({ name: r.name, basket: r.basketLabel, strategyId: r.strategyId, promotedAt: r.promotedAt,
      train: r.result?.train, validate: r.result?.validate, hold: r.result?.hold, since: r.since, demoteReason: r.demoteReason });
    return { active: d.active.map(brief), demoted: d.demoted.map(brief), lastRun: d.lastRun?.day ?? null, waiting: d.waiting, note: d.note };
  },
};
registerTools(recommendedTool);
