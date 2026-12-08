// 주문 분류와 운용 위임 한도.
// 자율 주문 = 종목·수량·가격을 AI나 규칙이 정한 주문(장전 판단, origin 'strategy'). 오너의 건별 승인 대신 위임 한도가 범위를 정한다.
// 지시 주문 = 오너가 정했거나 확인한 주문(AX 대화, 시그널 채택, 확인한 제안). 한 번 확인하면 바로 전송한다.
// 한도를 넘은 자율 주문은 버리지 않고 제안(order_proposals)으로 남겨 오너가 고르게 한다.
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import type { Market } from './kis/types.ts';
import { marketClock } from './market-calendar.ts';

type Client = Pick<PoolClient, 'query'>;
export type OrderClass = 'autonomous' | 'directed';
/** Rule and AI origins whose content no person set. Owner approval of one of them (an accepted proposal) makes it directed. */
export const autonomousOrigins = ['strategy'] as const;
export function orderClass(origin: string | null | undefined, ownerApproved: boolean): OrderClass {
  return (autonomousOrigins as readonly string[]).includes(origin ?? '') && !ownerApproved ? 'autonomous' : 'directed';
}

export type Mandate = {
  version: number;
  markets: Market[];
  orderMax: Record<Market, number | null>;
  dailyBuyMax: Record<Market, number | null>;
  maxWeightPct: number | null;
  dailyLossPct: number | null;
  updatedAt: string;
};
export type MandateHold = { code: 'market' | 'order' | 'daily' | 'weight' | 'loss'; reason: string };
/** Why an order became a proposal: a mandate limit, or an adopted strategy's alert mode or budget (src/intent-router.ts). */
export type ProposalCode = MandateHold['code'] | 'alert' | 'budget';
export class MandateError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export async function readMandate(c: Client = db, lock = false): Promise<Mandate> {
  const { rows: [m] } = await c.query(`SELECT version::int,markets,kr_order_max,us_order_max,kr_daily_buy_max,us_daily_buy_max,
    max_weight_pct,daily_loss_pct,updated_at FROM trading_mandate WHERE singleton${lock ? ' FOR UPDATE' : ''}`);
  return {
    version: m.version,
    markets: m.markets,
    orderMax: { KR: num(m.kr_order_max), US: num(m.us_order_max) },
    dailyBuyMax: { KR: num(m.kr_daily_buy_max), US: num(m.us_daily_buy_max) },
    maxWeightPct: num(m.max_weight_pct),
    dailyLossPct: num(m.daily_loss_pct),
    updatedAt: new Date(m.updated_at).toISOString(),
  };
}

function limit(v: unknown, label: string, max = Number.MAX_SAFE_INTEGER) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > max) throw new MandateError(label + '은(는) 0보다 큰 숫자이거나 비워 두어야 합니다.');
  return n;
}
/** Parses an owner's mandate form. Empty values mean no limit. */
export function validateMandate(input: Record<string, unknown>) {
  const markets = input.markets;
  if (!Array.isArray(markets) || markets.some((m) => m !== 'KR' && m !== 'US') || new Set(markets).size !== markets.length)
    throw new MandateError('위임할 시장을 확인하세요.');
  const pair = (v: unknown, label: string) => {
    const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
    return { KR: limit(o.KR, '국내 ' + label), US: limit(o.US, '미국 ' + label) };
  };
  return {
    markets: markets as Market[],
    orderMax: pair(input.orderMax, '1건 최대 금액'),
    dailyBuyMax: pair(input.dailyBuyMax, '하루 최대 매수 금액'),
    maxWeightPct: limit(input.maxWeightPct, '종목당 최대 비중', 100),
    dailyLossPct: limit(input.dailyLossPct, '하루 손실 한도', 100),
  };
}
type MandateDraft = ReturnType<typeof validateMandate>;

/** Live autonomous trading only runs with every amount bounded: no live order goes out on an empty mandate. */
export function liveMandateGaps(m: Pick<Mandate, 'markets' | 'orderMax' | 'dailyBuyMax' | 'dailyLossPct'>) {
  const gaps: string[] = [];
  if (!m.markets.length) gaps.push('위임 시장');
  for (const market of m.markets) {
    const name = market === 'KR' ? '국내' : '미국';
    if (m.orderMax[market] === null) gaps.push(name + ' 1건 최대 금액');
    if (m.dailyBuyMax[market] === null) gaps.push(name + ' 하루 최대 매수 금액');
  }
  if (m.dailyLossPct === null) gaps.push('하루 손실 한도');
  return gaps;
}

export async function saveMandate(expectedVersion: unknown, draft: MandateDraft) {
  if (!Number.isInteger(expectedVersion)) throw new MandateError('위임 한도 버전을 확인하세요.');
  return await transaction(async (c) => {
    // Lock order settings → mandate, the same as the order claim in execution.ts, so the two never deadlock.
    const { rows: [s] } = await c.query('SELECT autonomous_live FROM settings FOR UPDATE');
    const current = await readMandate(c, true);
    if (current.version !== expectedVersion) throw new MandateError('다른 곳에서 위임 한도가 바뀌었습니다. 새로 불러온 뒤 다시 저장하세요.', 409);
    const gaps = liveMandateGaps(draft);
    if (s.autonomous_live && gaps.length)
      throw new MandateError('실전 자율 운용 중에는 비울 수 없습니다: ' + gaps.join(', '), 409);
    await c.query(`UPDATE trading_mandate SET version=version+1,markets=$1,kr_order_max=$2,us_order_max=$3,kr_daily_buy_max=$4,
      us_daily_buy_max=$5,max_weight_pct=$6,daily_loss_pct=$7,updated_at=now() WHERE singleton`,
      [draft.markets, draft.orderMax.KR, draft.orderMax.US, draft.dailyBuyMax.KR, draft.dailyBuyMax.US, draft.maxWeightPct, draft.dailyLossPct]);
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['mandate.saved', JSON.stringify(draft)]);
    return await readMandate(c);
  });
}

const money = (n: number, market: Market) =>
  n.toLocaleString('ko-KR', { maximumFractionDigits: market === 'US' ? 2 : 0 }) + (market === 'US' ? ' USD' : '원');
type Candidate = { market: Market; symbol: string; side: 'buy' | 'sell'; quantity: number; price: number; tradingDate: string };

/** Whether an autonomous order fits the owner's mandate. Sells only need a delegated market: they never add exposure. */
export async function checkMandate(c: Client, o: Candidate, m: Mandate, now = new Date()): Promise<MandateHold | null> {
  if (!m.markets.includes(o.market)) return { code: 'market', reason: (o.market === 'KR' ? '국내' : '미국') + ' 시장은 자율 운용 위임 밖입니다.' };
  if (o.side === 'sell') return null;
  const amount = o.quantity * o.price;
  const orderMax = m.orderMax[o.market];
  if (orderMax !== null && amount > orderMax)
    return { code: 'order', reason: '주문금액 ' + money(amount, o.market) + '이 1건 한도 ' + money(orderMax, o.market) + '를 넘습니다.' };
  const dailyMax = m.dailyBuyMax[o.market];
  if (dailyMax !== null) {
    // Autonomous buys already handed to the broker today. Owner-approved orders are directed and do not use the mandate.
    const { rows: [d] } = await c.query(`SELECT coalesce(sum(o.quantity*o.price),0)::float8 AS used FROM orders o JOIN candidates c ON c.id=o.candidate_id
      WHERE o.market=$1 AND o.trading_date=$2 AND o.side='buy' AND c.origin=ANY($3) AND o.owner_approved_at IS NULL
      AND o.status NOT IN ('rejected','not_sent')`, [o.market, o.tradingDate, autonomousOrigins]);
    if (d.used + amount > dailyMax)
      return { code: 'daily', reason: '오늘 자율 매수 ' + money(d.used, o.market) + ' + 이번 ' + money(amount, o.market) + '가 하루 한도 ' + money(dailyMax, o.market) + '를 넘습니다.' };
  }
  if (m.maxWeightPct !== null || m.dailyLossPct !== null) {
    const { rows: [v] } = await c.query(`SELECT as_of,nav::float8,fx::float8,holdings FROM valuations WHERE as_of > $1::timestamptz - interval '3 days'
      ORDER BY as_of DESC LIMIT 1`, [now]);
    if (m.maxWeightPct !== null) {
      const fx = o.market === 'US' ? v?.fx : 1;
      if (!v || !(v.nav > 0) || !(fx > 0)) return { code: 'weight', reason: '최근 계좌 평가나 환율이 없어 종목 비중을 확인하지 못했습니다.' };
      const held = (v.holdings as { market: string; symbol: string; valueKrw?: number | null }[])
        .find((h) => h.market === o.market && h.symbol === o.symbol);
      if (held && typeof held.valueKrw !== 'number') return { code: 'weight', reason: '보유 평가액이 없어 종목 비중을 확인하지 못했습니다.' };
      // Buys of this symbol the valuation does not show yet: orders placed after it (whole amount, filled or not),
      // and the unfilled rest of earlier buys still working. Directed buys count too: they are exposure all the same.
      const { rows: [p] } = await c.query(`SELECT coalesce(sum(CASE WHEN o.created_at > $3 THEN o.quantity*o.price
          ELSE (o.quantity-o.filled)*o.price END),0)::float8 AS pending
        FROM orders o WHERE o.market=$1 AND o.symbol=$2 AND o.side='buy'
          AND (o.created_at > $3 OR o.status IN ('sending','uncertain','unknown','open','partial'))
          AND o.status NOT IN ('rejected','not_sent')`, [o.market, o.symbol, v.as_of]);
      const weight = ((held?.valueKrw ?? 0) + (p.pending + amount) * fx) / v.nav * 100;
      if (weight > m.maxWeightPct)
        return { code: 'weight', reason: '매수 후 ' + o.symbol + ' 비중 ' + weight.toFixed(1) + '%가 한도 ' + m.maxWeightPct + '%를 넘습니다.' };
    }
    if (m.dailyLossPct !== null && !(v?.nav > 0))
      return { code: 'loss', reason: '최근 계좌 평가가 없어 하루 손실 한도를 확인하지 못했습니다.' };
    if (m.dailyLossPct !== null) {
      // Loss against the last valuation before today in Korea. Without one (first day) there is nothing to compare.
      const { rows: [base] } = await c.query(`SELECT nav::float8 FROM valuations WHERE nav > 0
        AND as_of < date_trunc('day', $1::timestamptz AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul' ORDER BY as_of DESC LIMIT 1`, [now]);
      const change = base ? (v.nav / base.nav - 1) * 100 : null;
      if (change !== null && change <= -m.dailyLossPct)
        return { code: 'loss', reason: '오늘 계좌 평가 ' + change.toFixed(2) + '%로 하루 손실 한도 -' + m.dailyLossPct + '%에 닿아 자율 매수를 멈췄습니다.' };
    }
  }
  return null;
}

/** Records an over-limit autonomous order as a proposal once; the owner's decision is never overwritten. */
export async function proposeOrder(c: Client, candidateId: string, hold: { code: ProposalCode; reason: string }) {
  await c.query(`INSERT INTO order_proposals(candidate_id,code,reason) VALUES($1,$2,$3)
    ON CONFLICT(candidate_id) DO UPDATE SET code=excluded.code,reason=excluded.reason WHERE order_proposals.status='pending'`,
    [candidateId, hold.code, hold.reason]);
}

/**
 * The owner's decision on a pending proposal. Accepting records an owner approval valid until the session close,
 * so the next trade session sends it as a directed order. Returns null, or the sentence explaining why nothing changed.
 * Password checks belong to the caller (settings screen, AX card).
 */
export async function decideProposal(candidateId: string, accept: boolean, now: Date, via: string): Promise<string | null> {
  return await transaction(async (c) => {
    const { rows: [p] } = await c.query(`SELECT p.status,c.market,c.trading_date::text AS day FROM order_proposals p
      JOIN candidates c ON c.id=p.candidate_id WHERE p.candidate_id=$1 FOR UPDATE OF p`, [candidateId]);
    if (!p || p.status !== 'pending') return '처리할 제안이 없습니다.';
    if (accept) {
      const session = marketClock(p.market, now);
      if (p.day !== session.date || !['pre', 'open'].includes(session.phase) || !session.close) return '이 제안의 주문 가능 시간이 지났습니다.';
      await c.query(`INSERT INTO live_approvals(candidate_id,expires_at) VALUES($1,$2)
        ON CONFLICT(candidate_id) DO UPDATE SET approved_at=now(),expires_at=excluded.expires_at`, [candidateId, session.close]);
    }
    await c.query('UPDATE order_proposals SET status=$2,decided_at=now() WHERE candidate_id=$1', [candidateId, accept ? 'accepted' : 'dismissed']);
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['proposal.' + (accept ? 'accept' : 'dismiss'), candidateId + ' · ' + via]);
    return null;
  });
}
