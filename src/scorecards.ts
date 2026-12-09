// 피드백 v1: 전략 성적표. Every signal is scored after 1, 5 and 20 sessions whether or not the owner adopted it, so the
// scorecard judges the rules themselves; owner decisions and fills are kept beside it. A version whose buy signals fall
// below the 5th percentile of what its own backtest trades would give for the same sample is paused by the server
// (no new signals) and the owner decides whether to switch it on again. The AI pre-open input reads a short digest.
import type { PoolClient } from 'pg';
import { rejectReasons } from './signals.ts';

type Client = Pick<PoolClient, 'query'>;
export const minSample = 20;
export type ScoreStatus = 'insufficient' | 'ok' | 'watch' | 'stop';
export type SignalRow = { side: 'buy' | 'sell'; status: string; reasonCode: string | null; r1: number | null; r5: number | null; r20: number | null; day?: string | null };
export type FillRow = { side: 'buy' | 'sell'; quantity: number; filled: number; limitPrice: number; fillPrice: number | null };
export type Expected = { grade: string | null; trades: number[]; avgHoldBars: number | null; winRatePct: number | null; symbol: string };

const r2 = (v: number) => Math.round(v * 100) / 100;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pick = (r: SignalRow, h: 1 | 5 | 20) => (h === 1 ? r.r1 : h === 5 ? r.r5 : r.r20);

/** The scoring horizon closest to how long the backtest held a trade. */
export function horizonFor(avgHoldBars: number | null | undefined): 1 | 5 | 20 {
  if (avgHoldBars == null || !(avgHoldBars > 0)) return 5;
  return avgHoldBars <= 2 ? 1 : avgHoldBars <= 10 ? 5 : 20;
}

/** Percentiles of the mean of `n` trades drawn with replacement from the backtest (deterministic). */
export function sampleMeans(trades: number[], n: number, runs = 1000, seed = 7) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0) / 2 ** 32);
  const means: number[] = [];
  for (let k = 0; k < runs; k++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += trades[Math.floor(rnd() * trades.length)];
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const q = (p: number) => r2(means[Math.min(means.length - 1, Math.floor(p * means.length))]);
  return { p5: q(0.05), p25: q(0.25), p50: q(0.5) };
}

/** Points the path keeps at most; a long history is thinned evenly, always keeping the newest signal. */
export const pathPoints = 40;
/** From this many scored buys the backtest range is drawn; fewer would make the range too wide to read. */
export const pathBandFrom = 5;

/**
 * 누적 비교: the running average of scored buy signals in signal order, beside what the version's own backtest trades
 * would give for the same number of signals (5th, 25th and 50th percentile of 300 resamples; the newest point uses the
 * same 1,000-resample band as the status). This is the stop rule drawn over time.
 */
export function scorePath(buys: { day: string | null; r: number }[], trades: number[] | null, lastBand: { p5: number; p25: number; p50: number } | null) {
  if (!buys.length) return [];
  const n = buys.length, keep = new Set<number>();
  if (n <= pathPoints) for (let i = 1; i <= n; i++) keep.add(i);
  else for (let k = 0; k < pathPoints; k++) keep.add(Math.max(1, Math.round(((k + 1) / pathPoints) * n)));
  keep.add(n);
  const out: { n: number; day: string | null; avgPct: number; p5Pct: number | null; p25Pct: number | null; p50Pct: number | null }[] = [];
  let sum = 0;
  for (let i = 1; i <= n; i++) {
    sum += buys[i - 1].r;
    if (!keep.has(i)) continue;
    const band = trades && i >= pathBandFrom ? (i === n && lastBand ? lastBand : sampleMeans(trades, i, 300)) : null;
    out.push({ n: i, day: buys[i - 1].day, avgPct: r2(sum / i), p5Pct: band?.p5 ?? null, p25Pct: band?.p25 ?? null, p50Pct: band?.p50 ?? null });
  }
  return out;
}

export function scorecard(signals: SignalRow[], fills: FillRow[], expected: Expected | null) {
  const horizon = horizonFor(expected?.avgHoldBars);
  const scored = signals.map((r, i) => ({ r, i })).filter(({ r }) => r.side === 'buy' && pick(r, horizon) != null)
    .sort((a, b) => (a.r.day ?? '').localeCompare(b.r.day ?? '') || a.i - b.i);
  const buys = scored.map(({ r }) => pick(r, horizon)!);
  const avgAt = (rows: SignalRow[], h: 1 | 5 | 20) => {
    const xs = rows.map((r) => pick(r, h)).filter((v): v is number => v != null);
    return xs.length ? r2(mean(xs)) : null;
  };
  const count = (status: string) => signals.filter((r) => r.status === status).length;
  const adopted = count('adopted'), rejected = count('rejected'), expired = count('expired');
  const decided = adopted + rejected + expired;
  const reasons = Object.entries(rejectReasons).map(([code, label]) => ({ code, label, count: signals.filter((r) => r.status === 'rejected' && r.reasonCode === code).length }))
    .filter((x) => x.count > 0).sort((a, b) => b.count - a.count).map((x) => ({ ...x, pct: r2((x.count / rejected) * 100) }));
  const sent = fills.filter((f) => f.quantity > 0), done = sent.filter((f) => f.filled > 0 && f.fillPrice != null && f.limitPrice > 0);
  const slip = done.map((f) => (f.fillPrice! / f.limitPrice - 1) * 100 * (f.side === 'buy' ? 1 : -1));
  const exp = expected && expected.trades.length >= 10 ? expected : null;
  const band = exp && buys.length >= minSample ? sampleMeans(exp.trades, buys.length) : null;
  const avg = buys.length ? r2(mean(buys)) : null, hit = buys.length ? r2((buys.filter((v) => v > 0).length / buys.length) * 100) : null;
  let status: ScoreStatus, reason: string;
  if (buys.length < minSample) { status = 'insufficient'; reason = '표본 부족 · 매수 시그널 ' + buys.length + '/' + minSample + '건 채점 · 규칙에 쓰지 않음'; }
  else if (band && avg! < band.p5) { status = 'stop'; reason = '시그널 평균 ' + avg + '%가 백테스트 기대치 하위 5%(' + band.p5 + '%)보다 낮음'; }
  else if (band && avg! < band.p25) { status = 'watch'; reason = '시그널 평균 ' + avg + '%가 백테스트 기대치 하위 25%(' + band.p25 + '%)보다 낮음'; }
  else if (!band && avg! < 0 && hit! < 40) { status = 'watch'; reason = '백테스트 기준 없음 · 평균 ' + avg + '%, 적중 ' + hit + '%'; }
  else { status = 'ok'; reason = band ? '백테스트 기대 범위 안' : '백테스트 기준 없음 · 평균 수익 양호'; }
  const lastBand = band ?? (exp && buys.length >= pathBandFrom ? sampleMeans(exp.trades, buys.length) : null);
  return {
    status, reason, horizon, minSample,
    path: scorePath(scored.map(({ r }, k) => ({ day: r.day ?? null, r: buys[k] })), exp?.trades ?? null, lastBand),
    signals: {
      total: signals.length, buy: signals.filter((r) => r.side === 'buy').length, sell: signals.filter((r) => r.side === 'sell').length,
      scored: buys.length, avgPct: avg, hitPct: hit,
      avg1dPct: avgAt(signals, 1), avg5dPct: avgAt(signals, 5), avg20dPct: avgAt(signals, 20),
    },
    decisions: {
      adopted, rejected, expired, open: count('open'), adoptRatePct: decided ? r2((adopted / decided) * 100) : null, reasons,
      // Was the owner right? The later return of what was adopted against what was turned down, at the same horizon.
      adoptedAvgPct: avgAt(signals.filter((r) => r.status === 'adopted'), horizon), rejectedAvgPct: avgAt(signals.filter((r) => r.status === 'rejected'), horizon),
    },
    fills: { orders: sent.length, filledPct: sent.length ? r2((done.length / sent.length) * 100) : null, slippagePct: slip.length ? r2(mean(slip)) : null },
    expected: expected ? {
      symbol: expected.symbol, grade: expected.grade, trades: expected.trades.length, winRatePct: expected.winRatePct,
      avgTradePct: expected.trades.length ? r2(mean(expected.trades)) : null, avgHoldBars: expected.avgHoldBars,
      p5Pct: band?.p5 ?? null, p25Pct: band?.p25 ?? null, p50Pct: band?.p50 ?? null,
    } : null,
  };
}
export type Scorecard = ReturnType<typeof scorecard>;
export const statusLabels: Record<ScoreStatus, string> = { insufficient: '표본 부족', ok: '정상', watch: '주의', stop: '정지 기준' };

/** Recomputes today's scorecard for every strategy version that has signals; pauses a version that newly reaches 'stop'. */
export async function refreshScorecards(c: Client, day: string) {
  const { rows: versions } = await c.query<{ id: string; version: number; latest: number; status: string; name: string; scheduled: boolean }>(
    `SELECT DISTINCT g.strategy_id::text AS id,g.version,s.status,s.name,
       (SELECT max(version) FROM strategy_versions v WHERE v.strategy_id=g.strategy_id)::int AS latest,
       coalesce((SELECT jsonb_typeof(v.rules->'schedule')='object' FROM strategy_versions v WHERE v.strategy_id=g.strategy_id AND v.version=g.version),false) AS scheduled
     FROM signals g JOIN strategies s ON s.id=g.strategy_id`);
  const paused: string[] = [];
  for (const v of versions) {
    const { rows: signals } = await c.query<SignalRow>(
      `SELECT g.side,g.status,d.reason_code AS "reasonCode",g.bar_day::text AS day,
         (SELECT return_pct::float8 FROM signal_outcomes o WHERE o.signal_id=g.id AND horizon=1) AS r1,
         (SELECT return_pct::float8 FROM signal_outcomes o WHERE o.signal_id=g.id AND horizon=5) AS r5,
         (SELECT return_pct::float8 FROM signal_outcomes o WHERE o.signal_id=g.id AND horizon=20) AS r20
       FROM signals g LEFT JOIN signal_decisions d ON d.signal_id=g.id WHERE g.strategy_id=$1 AND g.version=$2 ORDER BY g.bar_day,g.id`, [v.id, v.version]);
    const { rows: fills } = await c.query<FillRow>(
      `SELECT c.side,c.quantity,coalesce(o.filled,0) AS filled,c.price::float8 AS "limitPrice",
         CASE WHEN o.filled>0 AND o.filled_amount>0 THEN (o.filled_amount/o.filled)::float8 END AS "fillPrice"
       FROM signals g JOIN signal_decisions d ON d.signal_id=g.id AND d.decision='adopt'
       JOIN candidates c ON c.id=d.candidate_id JOIN orders o ON o.candidate_id=c.id
       WHERE g.strategy_id=$1 AND g.version=$2`, [v.id, v.version]);
    const run = (await c.query<{ symbol: string; grade: string | null; trades: number[] | null; hold: number | null; win: number | null }>(
      `SELECT symbol,grade,(SELECT array_agg((t->>'returnPct')::float8) FROM jsonb_array_elements(result->'trades') t) AS trades,
         (summary->>'avgHoldBars')::float8 AS hold,(summary->>'winRatePct')::float8 AS win
       FROM backtest_runs WHERE strategy_id=$1 AND version=$2 ORDER BY created_at DESC LIMIT 1`, [v.id, v.version])).rows[0];
    const card = scorecard(signals, fills, run ? { symbol: run.symbol, grade: run.grade, trades: run.trades ?? [], avgHoldBars: run.hold, winRatePct: run.win } : null);
    const before = (await c.query<{ status: ScoreStatus }>(
      `SELECT status FROM strategy_scorecards WHERE strategy_id=$1 AND version=$2 AND day<$3 ORDER BY day DESC LIMIT 1`, [v.id, v.version, day])).rows[0]?.status;
    await c.query(
      `INSERT INTO strategy_scorecards(strategy_id,version,day,status,data) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(strategy_id,version,day) DO UPDATE SET status=excluded.status,data=excluded.data,computed_at=now()`,
      [v.id, v.version, day, card.status, JSON.stringify(card)]);
    // Only a change into 'stop' pauses, so an owner who switches the strategy back on is not overruled every day.
    // 정기 매수 is the owner's standing instruction, so the scorecard reports on it but never pauses it.
    if (card.status === 'stop' && before !== 'stop' && v.version === v.latest && v.status === 'signal' && !v.scheduled) {
      await c.query(`UPDATE strategies SET status='paused',paused_reason=$2,paused_at=now(),updated_at=now() WHERE id=$1 AND status='signal'`,
        [v.id, '자동 정지 · v' + v.version + ' ' + card.reason]);
      paused.push(v.name);
    }
  }
  return { versions: versions.length, paused };
}

/** Newest scorecard of each version of one strategy, newest version first, with the last 30 days of status. */
export async function strategyScorecards(c: Client, id: string) {
  const { rows } = await c.query<{ version: number; day: string; status: ScoreStatus; data: Scorecard }>(
    `SELECT DISTINCT ON (version) version,day::text,status,data FROM strategy_scorecards WHERE strategy_id=$1 ORDER BY version DESC,day DESC`, [id]);
  const { rows: history } = await c.query<{ version: number; day: string; status: ScoreStatus }>(
    `SELECT version,day::text,status FROM strategy_scorecards WHERE strategy_id=$1 AND day > current_date - 30 ORDER BY day`, [id]);
  return rows.map((r) => ({ ...r, label: statusLabels[r.status], history: history.filter((h) => h.version === r.version).map((h) => ({ day: h.day, status: h.status })) }));
}

/** Short numbers for the AI pre-open input: rule strategy scorecards and why the owner turns signals down. */
export async function signalDigest(c: Client, market: 'KR' | 'US') {
  const { rows } = await c.query<{ name: string; version: number; strategy_status: string; status: ScoreStatus; data: Scorecard }>(
    `SELECT DISTINCT ON (k.strategy_id) s.name,k.version,s.status AS strategy_status,k.status,k.data
     FROM strategy_scorecards k JOIN strategies s ON s.id=k.strategy_id
     WHERE s.market=$1 AND s.status IN ('signal','paused') AND k.day > current_date - 7
     ORDER BY k.strategy_id,k.version DESC,k.day DESC`, [market]);
  const { rows: reasons } = await c.query<{ code: string; n: number }>(
    `SELECT d.reason_code AS code,count(*)::int AS n FROM signal_decisions d JOIN signals g ON g.id=d.signal_id
     WHERE g.market=$1 AND d.decision='reject' AND d.decided_at > now() - interval '90 days' GROUP BY 1 ORDER BY 2 DESC`, [market]);
  if (!rows.length && !reasons.length) return null;
  const total = reasons.reduce((a, r) => a + r.n, 0);
  return {
    note: '규칙 전략 시그널의 사후 수익(채택 여부 무관)과 오너 거절 이유. 표본 부족 전략은 참고만 하라.',
    strategies: rows.map((r) => ({
      name: r.name, version: r.version, running: r.strategy_status === 'signal', status: statusLabels[r.status], horizonDays: r.data.horizon,
      scored: r.data.signals.scored, avgPct: r.data.signals.avgPct, hitPct: r.data.signals.hitPct, adoptRatePct: r.data.decisions.adoptRatePct,
    })),
    ownerRejections: reasons.slice(0, 3).map((r) => ({ reason: rejectReasons[r.code as keyof typeof rejectReasons] ?? r.code, pct: Math.round((r.n / total) * 100) })),
  };
}
