// 시그널: rule strategies switched on produce buy/sell proposals from the newest closed daily bar.
// Adopting one creates an order candidate (origin 'signal'); the worker sends it in the paper account at the open,
// and the live account still needs the owner's password approval, exactly like other live candidates.
import type { PoolClient } from 'pg';
import { atomic } from './db.ts';
import { evaluate, indicator, krTick, scheduledDay, scheduleQuantity, scheduleText, type Bar, type Condition, type Operand, type Rules } from './backtest.ts';
import { loadBars, LabError } from './strategy-lab.ts';
import { marketClock } from './market-calendar.ts';
import { riskFlags } from './dart.ts';
import { writeIntent, type Check } from './adoption.ts';

type Client = Pick<PoolClient, 'query'>;
type Market = 'KR' | 'US';

/** Session the order would trade in: today if before or during the regular session, else the next trading day. */
export function nextSession(market: Market, now: Date): { date: string; close: string } | null {
  for (let k = 0; k < 12; k++) {
    const s = marketClock(market, new Date(now.getTime() + k * 86_400_000));
    if (s.phase === 'unknown') return null; // Never roll an unverified trading day into a later order.
    if (!s.open || !s.close) continue;
    if (k === 0 && (s.phase === 'post' || now.getTime() >= Date.parse(s.close))) continue;
    return { date: s.date, close: s.close };
  }
  return null;
}

const opNames: Record<string, string> = { '>': '>', '<': '<', '>=': '≥', '<=': '≤', crossAbove: '위로 돌파', crossBelow: '아래로 돌파' };
/** 조건 체크리스트: each condition of the group that fired (or failed), with the left value, the right value and whether it held on the bar. */
export function conditionChecks(bars: Bar[], conditions: Condition[], i: number, cache: Map<string, unknown>): Check[] {
  return conditions.map((cond) => {
    const side = (o: Operand) => ('value' in o ? o.value : indicator(bars, o, cache as never)[i]);
    const l = side(cond.left), r = side(cond.right);
    return { label: operandLabel(cond.left) + ' ' + (opNames[cond.op] ?? cond.op) + ' ' + operandLabel(cond.right),
      value: l == null ? null : round(l, 4), target: r == null ? null : round(r, 4), pass: !!evaluate(bars, { all: [cond] }, cache as never)[i] };
  });
}
export function operandLabel(o: Operand): string {
  if ('value' in o) return String(o.value);
  const n = 'period' in o ? o.period : undefined;
  return ({ close: '종가', open: '시가', high: '고가', low: '저가', volume: '거래량', sma: n + '일 이동평균', ema: n + '일 지수이동평균',
    rsi: 'RSI(' + n + ')', atr: 'ATR(' + n + ')', volumeRatio: '거래량 배수(' + n + '일)', highest: '직전 ' + n + '일 최고가', lowest: '직전 ' + n + '일 최저가',
    macd: 'MACD', macdSignal: 'MACD 시그널', macdHist: 'MACD 히스토그램', bbUpper: '볼린저 상단', bbLower: '볼린저 하단' } as Record<string, string>)[o.ind] ?? o.ind;
}
const limitPrice = (market: Market, price: number) => (market === 'US' ? Math.round(price * 100) / 100 : Math.round(price / krTick(price)) * krTick(price));
/** 정기 매수 goes in at the open, so its limit sits this far above the last close: a normal opening gap still fills (at the ask). */
export const scheduleHeadroomPct = 2;
export const limitAbove = (market: Market, close: number) => {
  const p = close * (1 + scheduleHeadroomPct / 100);
  return market === 'US' ? Math.ceil(p * 100) / 100 : Math.ceil(p / krTick(p)) * krTick(p);
};
const round = (v: number, d = 2) => Number(v.toFixed(d));

async function account(c: Client, market: Market) {
  const v = (await c.query<{ holdings: { market: string; symbol: string; quantity: number; averagePrice?: number | null }[]; account_details: { cash?: Record<string, number | null> } | null }>(
    `SELECT holdings,account_details FROM valuations WHERE as_of > now() - interval '3 days' ORDER BY as_of DESC LIMIT 1`)).rows[0];
  const held = new Map((v?.holdings ?? []).filter((h) => h.market === market && h.quantity > 0).map((h) => [h.symbol, h]));
  const cash = v?.account_details?.cash?.[market === 'KR' ? 'KRW' : 'USD'];
  return { held, cash: typeof cash === 'number' && cash > 0 ? cash : null };
}

const staleDays = 7;

/** Evaluates every strategy switched on for signals (or one of them) and stores new proposals. Returns how many were added. */
export async function generateSignals(c: Client, market: Market, now = new Date(), strategyId?: string) {
  const session = nextSession(market, now);
  if (!session) return 0;
  const { rows: strategies } = await c.query<{ id: string; name: string; version: number; rules: Rules; symbols: string[]; last: string | null }>(
    `SELECT s.id::text,s.name,v.version,v.rules,s.signal_symbols AS symbols,
       (SELECT symbol FROM backtest_runs r WHERE r.strategy_id=s.id ORDER BY created_at DESC LIMIT 1) AS last
     FROM strategies s CROSS JOIN LATERAL (SELECT version,rules FROM strategy_versions WHERE strategy_id=s.id ORDER BY version DESC LIMIT 1) v
     WHERE s.status='signal' AND s.market=$1 AND ($2::bigint IS NULL OR s.id=$2::bigint)`, [market, strategyId ?? null]);
  if (!strategies.length) return 0;
  const { held, cash } = await account(c, market);
  let added = 0;
  for (const s of strategies) {
    const symbols = s.symbols.length ? s.symbols : s.last ? [s.last] : [];
    for (const symbol of symbols) {
      const bars = await loadBars(c, market, symbol, 2);
      if (bars.length < 60) continue;
      const i = bars.length - 1, last = bars[i], cache = new Map();
      // A stale close (data feed stopped) must not produce a proposal for the next session.
      if (Date.parse(session.date) - Date.parse(last.day) > staleDays * 86400000) continue;
      const position = held.get(symbol);
      let side: 'buy' | 'sell' | null = null, reason = '';
      let group = s.rules.entry;
      if (position) {
        const avg = position.averagePrice ?? null;
        const exit = (s.rules.exit?.all?.length || s.rules.exit?.any?.length) ? evaluate(bars, s.rules.exit, cache)[i] : false;
        if (exit) { side = 'sell'; reason = '매도 조건 충족'; group = s.rules.exit; }
        else if (avg && s.rules.stopLossPct != null && last.close <= avg * (1 - s.rules.stopLossPct / 100)) { side = 'sell'; reason = '손절 ' + s.rules.stopLossPct + '% 도달(평균단가 기준)'; }
        else if (avg && s.rules.takeProfitPct != null && last.close >= avg * (1 + s.rules.takeProfitPct / 100)) { side = 'sell'; reason = '익절 ' + s.rules.takeProfitPct + '% 도달(평균단가 기준)'; }
      }
      const plan = s.rules.schedule ?? null;
      const filtered = (s.rules.entry?.all?.length ?? 0) + (s.rules.entry?.any?.length ?? 0) > 0;
      // An exit comes first. 정기 매수 buys every scheduled session, held or not (it accumulates); entry conditions, if any, filter the day.
      if (!side && plan) {
        if (scheduledDay(plan.every, last.day, session.date) && (!filtered || evaluate(bars, s.rules.entry, cache)[i]))
          { side = 'buy'; reason = '정기 매수 · ' + scheduleText(plan, market) + (filtered ? ' · 조건 충족' : ''); }
      } else if (!side && !position && evaluate(bars, s.rules.entry, cache)[i]) { side = 'buy'; reason = '매수 조건 충족'; }
      if (!side) continue;
      // A stop or target is judged against the average price, so that is the evidence; otherwise the rule's own operands.
      const priceExit = side === 'sell' && reason !== '매도 조건 충족';
      const conditions = priceExit ? [] : [...(group.all ?? []), ...(group.any ?? [])];
      const seen = new Set<string>(), evidence: { label: string; value: number }[] = [];
      if (priceExit) evidence.push({ label: '평균단가', value: position!.averagePrice! }, { label: '종가', value: last.close },
        { label: '평균단가 대비(%)', value: round((last.close / position!.averagePrice! - 1) * 100, 2) });
      for (const cond of conditions) for (const o of [cond.left, cond.right]) {
        if ('value' in o) continue;
        const key = JSON.stringify(o); if (seen.has(key)) continue; seen.add(key);
        const v = indicator(bars, o, cache)[i];
        if (v != null) evidence.push({ label: operandLabel(o), value: round(v, 4) });
      }
      const scheduled = side === 'buy' && !!plan;
      const price = scheduled ? limitAbove(market, last.close) : limitPrice(market, last.close);
      const quantity = side === 'sell' ? position!.quantity : scheduled ? scheduleQuantity(plan!, price)
        : cash ? Math.floor((cash * (s.rules.positionPct ?? 100)) / 100 / price) : 0;
      if (scheduled && quantity < 1) continue;
      const name = (await c.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [market, symbol])).rows[0]?.name ?? symbol;
      const checks: Check[] = scheduled && !filtered ? [{ label: '정기 매수일 (' + scheduleText(plan!, market) + ')', value: null, target: null, pass: true }]
        : priceExit
        ? [{ label: reason, value: last.close, target: round(position!.averagePrice! * (1 + (reason.startsWith('손절') ? -s.rules.stopLossPct! : s.rules.takeProfitPct!) / 100), 4), pass: true }]
        : conditionChecks(bars, conditions, i, cache);
      // The signal and its intent commit together: a failed intent leaves no signal behind, so the next pass makes both.
      const made = await atomic(c, async (u) => {
        const { rows: [row] } = await u.query<{ id: string }>(
          `INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,evidence,expires_at,checks)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT DO NOTHING RETURNING id::text`,
          [s.id, s.version, market, symbol, name, side, last.day, last.close, quantity, price, session.date, reason, JSON.stringify(evidence), session.close, JSON.stringify(checks)]);
        if (!row) return false;
        // 채택한 전략이면 같은 시그널로 매매 의도를 쓴다. 실행 라우터(AX)가 자동은 후보로, 알림은 제안으로 바꾼다.
        await writeIntent(u, { id: row.id, strategyId: s.id, strategyName: s.name, version: s.version, market, symbol, name, side, barDay: last.day,
          tradingDate: session.date, referencePrice: last.close, reason, checks, positionPct: s.rules.positionPct ?? null, expiresAt: session.close,
          quantity: scheduled ? quantity : null });
        return true;
      });
      if (made) added++;
    }
  }
  return added;
}

export async function expireSignals(c: Client, now = new Date()) {
  return (await c.query(`UPDATE signals SET status='expired' WHERE status='open' AND expires_at <= $1`, [now])).rowCount ?? 0;
}

/** Return after 1, 5 and 20 sessions from the signal's reference close, in the signal's direction (a sell gains when price falls). */
export async function scoreSignals(c: Client) {
  const { rows } = await c.query<{ id: string; market: string; symbol: string; side: string; bar_day: string; reference: number }>(
    `SELECT s.id::text,s.market,s.symbol,s.side,s.bar_day::text,s.reference_price::float8 AS reference FROM signals s
     WHERE (SELECT count(*) FROM signal_outcomes o WHERE o.signal_id=s.id) < 3 AND s.bar_day > current_date - 60`);
  let scored = 0;
  for (const s of rows) {
    const { rows: after } = await c.query<{ day: string; close: number }>(
      `SELECT day::text,close::float8 FROM daily_prices WHERE market=$1 AND symbol=$2 AND day>$3 ORDER BY day LIMIT 20`, [s.market, s.symbol, s.bar_day]);
    for (const h of [1, 5, 20]) {
      const bar = after[h - 1]; if (!bar) continue;
      const r = (bar.close / s.reference - 1) * 100 * (s.side === 'buy' ? 1 : -1);
      scored += (await c.query('INSERT INTO signal_outcomes(signal_id,horizon,day,return_pct) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [s.id, h, bar.day, round(r, 4)])).rowCount ?? 0;
    }
  }
  return scored;
}

export async function listSignals(c: Client, input: { market?: string | null; tab?: string | null }) {
  const market = input.market === 'KR' || input.market === 'US' ? input.market : null;
  const tab = ['today', 'pending', 'history'].includes(input.tab ?? '') ? input.tab : 'today';
  const where = tab === 'today' ? "s.status='open'" : tab === 'pending' ? "s.status='adopted' AND (o.id IS NULL OR o.status='not_sent')" : "s.status IN ('adopted','rejected','expired')";
  const { rows } = await c.query(
    `SELECT s.id::text,s.strategy_id::text AS "strategyId",st.name AS "strategyName",s.version,s.market,s.symbol,s.name,s.side,s.bar_day::text AS "barDay",
       s.reference_price::float8 AS "referencePrice",s.quantity,s.limit_price::float8 AS "limitPrice",s.trading_date::text AS "tradingDate",s.reason,s.evidence,
       s.status,s.created_at AS "createdAt",s.expires_at AS "expiresAt",s.checks,
       i.id::text AS "intentId",i.mode AS "intentMode",i.status AS "intentStatus",i.note AS "intentNote",i.weight_pct::float8 AS "intentWeightPct",
       d.decision,d.reason_code AS "reasonCode",d.note,d.quantity AS "decidedQuantity",d.price::float8 AS "decidedPrice",d.decided_at AS "decidedAt",
       o.status AS "orderStatus",o.filled,
       r.grade,r.summary->>'totalReturnPct' AS "testReturnPct",r.summary->>'maxDrawdownPct' AS "testDrawdownPct",
       (SELECT json_object_agg(horizon,return_pct) FROM signal_outcomes x WHERE x.signal_id=s.id) AS outcomes
     FROM signals s JOIN strategies st ON st.id=s.strategy_id
     LEFT JOIN signal_decisions d ON d.signal_id=s.id
     LEFT JOIN strategy_intents i ON i.signal_id=s.id
     LEFT JOIN orders o ON o.candidate_id=d.candidate_id
     LEFT JOIN LATERAL (SELECT grade,summary FROM backtest_runs b WHERE b.strategy_id=s.strategy_id AND b.version=s.version ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE ($1::text IS NULL OR s.market=$1) AND ${where}
     ORDER BY s.created_at DESC LIMIT 200`, [market]);
  const kr = rows.filter((r) => r.market === 'KR' && r.side === 'buy' && r.status === 'open').map((r) => r.symbol);
  const risky = kr.length ? await riskFlags(c as PoolClient, kr, new Date().toISOString().slice(0, 10)) : new Map();
  const counts = (await c.query<{ status: string; n: number }>(
    `SELECT status,count(*)::int AS n FROM signals WHERE ($1::text IS NULL OR market=$1) AND created_at > now() - interval '30 days' GROUP BY status`, [market])).rows;
  return { tab, items: rows.map((r) => ({ ...r, risk: risky.get(r.symbol) ?? null })), counts: Object.fromEntries(counts.map((x) => [x.status, x.n])),
    note: '저장된 일봉 마감 기준 · 장 마감 후 계산 · 실시간 아님' };
}

export const rejectReasons = { price: '비싸서', evidence: '근거 부족', weight: '비중 초과', other: '다른 이유' } as const;

/** Adopt → order candidate for the signal's session; reject → reason recorded. Both are final for the signal. */
export async function decideSignal(c: Client, id: string, input: { decision?: unknown; reason?: unknown; note?: unknown; quantity?: unknown; price?: unknown }, now = new Date()) {
  if (!/^\d{1,18}$/.test(id)) throw new LabError('시그널을 찾을 수 없습니다.', 404);
  const { rows: [s] } = await c.query<{ id: string; market: Market; symbol: string; name: string; side: 'buy' | 'sell'; quantity: number; limit_price: number;
    trading_date: string; status: string; expires_at: Date; strategy_name: string; version: number; reason: string }>(
    `SELECT s.id::text,s.market,s.symbol,s.name,s.side,s.quantity,s.limit_price::float8,s.trading_date::text,s.status,s.expires_at,st.name AS strategy_name,s.version,s.reason
     FROM signals s JOIN strategies st ON st.id=s.strategy_id WHERE s.id=$1 FOR UPDATE OF s`, [id]);
  if (!s) throw new LabError('시그널을 찾을 수 없습니다.', 404);
  if (s.status !== 'open' || s.expires_at <= now) throw new LabError('이미 처리했거나 유효 기한이 지난 시그널입니다.', 409);
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
  if (input.decision === 'reject') {
    const reason = typeof input.reason === 'string' && input.reason in rejectReasons ? input.reason : null;
    if (!reason) throw new LabError('거절 이유를 고르세요.');
    await c.query(`INSERT INTO signal_decisions(signal_id,decision,reason_code,note) VALUES($1,'reject',$2,$3)`, [id, reason, note]);
    await c.query(`UPDATE signals SET status='rejected' WHERE id=$1`, [id]);
    return { id, status: 'rejected' };
  }
  if (input.decision !== 'adopt') throw new LabError('채택 또는 거절을 고르세요.');
  const quantity = input.quantity === undefined ? s.quantity : Number(input.quantity);
  const price = input.price === undefined ? s.limit_price : Number(input.price);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1_000_000) throw new LabError('수량은 1 이상의 정수여야 합니다.');
  if (!(price > 0) || (s.market === 'KR' ? price % krTick(price) !== 0 : Math.round(price * 100) !== price * 100))
    throw new LabError(s.market === 'KR' ? '지정가는 호가 단위(' + krTick(price) + '원)에 맞아야 합니다.' : '지정가는 0.01 USD 단위여야 합니다.');
  const session = nextSession(s.market, now);
  if (!session) throw new LabError('거래 달력을 확인할 수 없어 주문일을 정하지 못했습니다.', 409);
  const exchange = (await c.query<{ exchange: string }>('SELECT exchange FROM instruments WHERE market=$1 AND symbol=$2', [s.market, s.symbol])).rows[0]?.exchange;
  if (!exchange) throw new LabError('종목 마스터에 없는 종목입니다.', 409);
  const candidate = 'SIG-' + id;
  await c.query(
    `INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,signal_id,strategy_version)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]','signal',$11,NULL)`,
    [candidate, s.market, s.symbol, s.name, exchange, session.date, s.side, quantity, price, '시그널 채택 · ' + s.strategy_name + ' v' + s.version + ' · ' + s.reason, id]);
  await c.query(`INSERT INTO signal_decisions(signal_id,decision,note,quantity,price,candidate_id) VALUES($1,'adopt',$2,$3,$4,$5)`, [id, note, quantity, price, candidate]);
  await c.query(`UPDATE signals SET status='adopted' WHERE id=$1`, [id]);
  return { id, status: 'adopted', candidateId: candidate, tradingDate: session.date };
}
