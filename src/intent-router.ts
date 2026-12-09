// 실행 라우터: 채택한 전략의 매매 의도(strategy_intents, 시그널·전략 작업이 씀)를 주문 후보로 바꾼다.
// 자동 = 자율 주문 후보(origin 'strategy', source 'adopted'): 같은 관문(위임 한도, 위험 공시, 일시중지·비상 정지)을 지나고 건별 승인은 없다.
// 알림 = 같은 후보를 제안(order_proposals, code 'alert')으로 올린다. 오너가 확인해야 지시 주문으로 나간다.
// 전략 예산(strategy_allocations): 자동 매수는 남은 예산만큼 줄이고, 한 주도 못 사거나 동시 보유 한도가 차면 제안(code 'budget')으로 남긴다.
// 매도는 그 전략이 산 수량만 판다. 계좌의 다른 보유분(오너가 산 것, 다른 전략이 산 것)은 건드리지 않는다.
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { recordEvent } from './events.ts';
import { proposeOrder } from './mandate.ts';
import { marketClock } from './market-calendar.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type RouteResult = { routed: number; proposed: number; held: number };
type Intent = {
  id: string; strategyId: string; strategyName: string; version: number; signalId: string; market: Market; symbol: string; name: string;
  side: 'buy' | 'sell'; tradingDate: string; weightPct: number | null; quantity: number | null; reason: string; checks: { pass: boolean }[]; status: string;
};
type Valuation = { nav: number; fx: number | null; holdings: { market: string; symbol: string; quantity?: number | null }[] };

const working = ['sending', 'uncertain', 'unknown', 'open', 'partial'];
const money = (n: number, market: Market) =>
  n.toLocaleString('ko-KR', { maximumFractionDigits: market === 'US' ? 2 : 0 }) + (market === 'US' ? ' USD' : '원');

/**
 * What an adopted strategy holds and has on the way, from its own orders only (source 'adopted').
 * Holdings and their cost follow the fills in order: a sale takes its share of the cost, and a closed position starts over.
 * Budget use is the cost of what it still holds plus buys not filled yet (working orders, queued candidates of the day
 * and later, proposals not dismissed), in the market's currency. Sells not filled yet are reserved, so two exits of one
 * strategy never sell more than it bought.
 */
export async function strategyBook(c: Client, strategyId: string, day: string) {
  const { rows } = await c.query<{ symbol: string; side: 'buy' | 'sell'; filled: number; amount: number; open: number; queued: number; price: number }>(
    `SELECT c.symbol,c.side,coalesce(o.filled,0)::float8 AS filled,coalesce(o.filled_amount,coalesce(o.filled,0)*o.price,0)::float8 AS amount,
       CASE WHEN o.status=ANY($3) THEN (o.quantity-o.filled)::float8 ELSE 0 END AS open,
       CASE WHEN (o.id IS NULL OR o.status='not_sent') AND c.trading_date>=$2::date AND p.status IS DISTINCT FROM 'dismissed'
         THEN c.quantity::float8 ELSE 0 END AS queued,
       coalesce(o.price,c.price)::float8 AS price
     FROM candidates c LEFT JOIN orders o ON o.candidate_id=c.id LEFT JOIN order_proposals p ON p.candidate_id=c.id
     WHERE c.strategy_id=$1 AND c.source='adopted' ORDER BY coalesce(o.created_at,c.created_at),c.id`, [strategyId, day, working]);
  const symbols = new Map<string, { held: number; cost: number; pending: number; selling: number }>();
  for (const r of rows) {
    const s = symbols.get(r.symbol) ?? { held: 0, cost: 0, pending: 0, selling: 0 };
    if (r.side === 'buy') {
      s.held += r.filled; s.cost += r.amount;
      s.pending += (r.open + r.queued) * r.price;
    } else {
      const sold = Math.min(r.filled, s.held);
      s.cost = s.held > 0 ? s.cost * (1 - sold / s.held) : 0;
      s.held -= sold;
      if (s.held <= 0) { s.held = 0; s.cost = 0; }
      s.selling += r.open + r.queued;
    }
    symbols.set(r.symbol, s);
  }
  const used = [...symbols.values()].reduce((x, s) => x + s.cost + s.pending, 0);
  const positions = [...symbols.entries()].filter(([, s]) => s.held > 0 || s.pending > 0).map(([symbol]) => symbol);
  return { symbols, used, positions };
}

async function latestValuation(c: Client, now: Date): Promise<Valuation | null> {
  const { rows: [v] } = await c.query(`SELECT nav::float8,fx::float8,holdings FROM valuations
    WHERE as_of > $1::timestamptz - interval '3 days' AND nav > 0 ORDER BY as_of DESC LIMIT 1`, [now]);
  return v ?? null;
}

async function hold(c: Client, i: Intent, note: string) {
  await c.query(`UPDATE strategy_intents SET status='held',note=$2,routed_at=now() WHERE id=$1`, [i.id, note]);
  await recordEvent({ kind: 'intent.held', severity: 'warning', market: i.market, subject: 'intent:' + i.id,
    title: '[의도 보류] ' + i.name + ' ' + (i.side === 'buy' ? '매수' : '매도') + ' · ' + i.strategyName,
    body: note + ' 시그널은 열어 두었으니 직접 채택할 수 있습니다.',
    data: { intent: i.id, signal: i.signalId, strategy: i.strategyId }, dedupe: 'intent:' + i.id + ':held' }, c);
  return 'held' as const;
}

/** Routes one intent inside the caller's transaction. Returns what became of it, or null when it was no longer new. */
export async function routeIntent(c: Client, id: string, now = new Date()): Promise<'routed' | 'proposed' | 'held' | null> {
  const { rows: [i] } = await c.query<Intent>(
    `SELECT i.id::text,i.strategy_id::text AS "strategyId",s.name AS "strategyName",i.version,i.signal_id::text AS "signalId",i.market,i.symbol,i.name,
       i.side,i.trading_date::text AS "tradingDate",i.weight_pct::float8 AS "weightPct",i.quantity,i.reason,i.checks,i.status
     FROM strategy_intents i JOIN strategies s ON s.id=i.strategy_id WHERE i.id=$1 FOR UPDATE OF i`, [id]);
  if (!i || i.status !== 'new') return null;
  const { rows: [a] } = await c.query<{ mode: 'auto' | 'alert'; budgetPct: number; maxPositions: number }>(
    `SELECT mode,budget_pct::float8 AS "budgetPct",max_positions AS "maxPositions" FROM strategy_allocations WHERE strategy_id=$1 FOR SHARE`, [i.strategyId]);
  if (!a) {
    await c.query(`UPDATE strategy_intents SET status='cancelled',note='채택 해제' WHERE id=$1`, [i.id]);
    return null;
  }
  const { rows: [sig] } = await c.query<{ status: string; price: number }>(
    'SELECT status,limit_price::float8 AS price FROM signals WHERE id=$1 FOR UPDATE', [i.signalId]);
  if (!sig || sig.status !== 'open') return hold(c, i, '오너가 이 시그널을 이미 직접 처리했습니다.');
  const exchange = (await c.query<{ exchange: string }>('SELECT exchange FROM instruments WHERE market=$1 AND symbol=$2', [i.market, i.symbol])).rows[0]?.exchange;
  if (!exchange) return hold(c, i, '종목 마스터에 없는 종목입니다.');
  const v = await latestValuation(c, now);
  const fx = i.market === 'US' ? v?.fx ?? null : 1;
  if (!v || !fx || !(fx > 0)) return hold(c, i, '최근 계좌 평가나 환율이 없어 수량을 정하지 못했습니다.');
  const book = await strategyBook(c, i.strategyId, i.tradingDate);
  const price = sig.price, unitKrw = price * fx;
  let quantity: number, budgetNote: string | null = null;
  const notes: string[] = [];

  if (i.side === 'sell') {
    const own = book.symbols.get(i.symbol);
    const mine = Math.max(0, (own?.held ?? 0) - (own?.selling ?? 0));
    const account = Number(v.holdings.find((h) => h.market === i.market && h.symbol === i.symbol)?.quantity ?? 0);
    quantity = Math.floor(Math.min(mine, account));
    if (quantity < 1) return hold(c, i, own?.selling ? '이 전략이 산 수량은 이미 다른 매도로 나가는 중입니다.'
      : '이 전략이 산 수량이 없어 팔지 않습니다. 계좌의 다른 보유분은 건드리지 않습니다.');
    if (quantity < mine) notes.push('계좌 보유 ' + account + '주까지만 매도');
  } else {
    // Opposite intents on one symbol and day: the exit goes, the entry waits (no buying and selling the same stock at once).
    const { rowCount: crossing } = await c.query(`SELECT 1 FROM strategy_intents WHERE market=$1 AND symbol=$2 AND trading_date=$3 AND side='sell'
      AND status IN ('new','routed','proposed') AND id<>$4 LIMIT 1`, [i.market, i.symbol, i.tradingDate, i.id]);
    if (crossing) return hold(c, i, '같은 날 다른 채택 전략이 이 종목을 팝니다. 사고팔기가 엇갈려 매수는 보류했습니다.');
    // 정기 매수 names its shares; other strategies a weight of the account.
    if (!i.quantity && !i.weightPct) return hold(c, i, '권장 비중이 없어 수량을 정하지 못했습니다.');
    const want = i.quantity ?? Math.floor((v.nav * i.weightPct!) / 100 / unitKrw);
    if (want < 1) return hold(c, i, '권장 비중 ' + i.weightPct + '%로는 한 주도 살 수 없습니다.');
    const leftKrw = (v.nav * a.budgetPct) / 100 - book.used * fx;
    const room = Math.max(0, Math.floor(leftKrw / unitKrw));
    const newSymbol = !book.positions.includes(i.symbol);
    if (newSymbol && book.positions.length >= a.maxPositions) {
      budgetNote = '동시 보유 ' + a.maxPositions + '종목 한도가 찼습니다.';
      quantity = want;
    } else if (room < 1) {
      budgetNote = '전략 예산 ' + a.budgetPct + '%를 다 썼습니다(남은 예산 ' + money(Math.max(0, leftKrw / fx), i.market) + ').';
      quantity = want;
    } else {
      quantity = Math.min(want, room);
      if (quantity < want) notes.push('전략 예산에 맞춰 ' + want + '주 → ' + quantity + '주');
    }
  }

  const passed = i.checks.filter((x) => x.pass).length;
  const reason = '채택 전략 ' + i.strategyName + ' v' + i.version + ' · ' + i.reason +
    (i.checks.length ? ' · 조건 ' + passed + '/' + i.checks.length + ' 충족' : '') + (notes.length ? ' · ' + notes.join(', ') : '');
  const candidate = 'INT-' + i.id;
  await c.query(
    `INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,signal_id,source,strategy_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]','strategy',$11,'adopted',$12)`,
    [candidate, i.market, i.symbol, i.name, exchange, i.tradingDate, i.side, quantity, price, reason, i.signalId, i.strategyId]);
  let status: 'routed' | 'proposed' = 'routed';
  if (a.mode === 'alert') {
    await proposeOrder(c, candidate, { code: 'alert', reason: '알림 전략 ' + i.strategyName + ': ' + i.reason + (budgetNote ? ' · ' + budgetNote : '') });
    status = 'proposed';
  } else if (budgetNote) {
    await proposeOrder(c, candidate, { code: 'budget', reason: budgetNote + ' ' + i.strategyName + ' 매수 신호를 제안으로 남깁니다.' });
    status = 'proposed';
  }
  // The signal is now taken care of: it leaves the 판단 대기 list and its fills count in the strategy's 실전 성적표.
  await c.query(`INSERT INTO signal_decisions(signal_id,decision,note,quantity,price,candidate_id) VALUES($1,'adopt',$2,$3,$4,$5)
    ON CONFLICT(signal_id) DO NOTHING`, [i.signalId, (a.mode === 'auto' ? '채택 전략 자동 실행' : '채택 전략 알림 제안'), quantity, price, candidate]);
  await c.query(`UPDATE signals SET status='adopted' WHERE id=$1`, [i.signalId]);
  await c.query(`UPDATE strategy_intents SET status=$2,candidate_id=$3,routed_at=now(),note=$4 WHERE id=$1`,
    [i.id, status, candidate, budgetNote ?? (notes.join(', ') || null)]);
  if (status === 'routed')
    await recordEvent({ kind: 'intent.routed', severity: 'info', market: i.market, subject: 'candidate:' + candidate,
      title: '[자율 후보] ' + i.name + ' ' + quantity + '주 ' + (i.side === 'buy' ? '매수' : '매도') + ' · ' + i.strategyName,
      body: reason + ' · 지정가 ' + money(price, i.market) + ' · 위임 한도 안이면 개장 뒤 건별 승인 없이 전송합니다.',
      data: { intent: i.id, candidate, strategy: i.strategyId, quantity, price }, dedupe: 'intent:' + i.id + ':routed' }, c);
  return status;
}

/** Routes the new intents of one market's trading day, oldest first, one transaction each. */
export async function routeDay(market: Market, day: string, now = new Date()): Promise<RouteResult> {
  const out: RouteResult = { routed: 0, proposed: 0, held: 0 };
  const { rows } = await db.query<{ id: string }>(`SELECT id::text FROM strategy_intents
    WHERE market=$1 AND trading_date=$2 AND status='new' AND expires_at>$3 ORDER BY created_at,id`, [market, day, now]);
  for (const { id } of rows) {
    // One router per market at a time, so two intents of one strategy never both see the same unused budget.
    const r = await transaction(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['intent-router:' + market]);
      return routeIntent(c, id, now);
    });
    if (r) out[r]++;
  }
  return out;
}

/** Worker entry: intents become candidates on their trading day, from the pre-open phase until the close. */
export async function routeIntents(market: Market, now = new Date()): Promise<RouteResult | null> {
  const session = marketClock(market, now);
  if (session.phase !== 'pre' && session.phase !== 'open') return null;
  return routeDay(market, session.date, now);
}
