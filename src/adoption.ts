// 채택 → 자동매매 (시그널·전략 4단계). 오너가 시그널이 켜진 전략을 실행 방식(자동·알림)과 전략 예산으로 채택하면,
// 장 마감 뒤 그 전략의 시그널마다 매매 의도(strategy_intents)가 함께 쓰인다. 의도를 주문 후보(자동) 또는 제안 카드(알림)로
// 바꾸는 일은 AX 실행 라우터의 몫이고, 이 모듈은 주문을 만들지 않는다. 등급·강등·정지는 생산 쪽(여기)에서 막는다.
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { recordEvent } from './events.ts';
import { AxActionError, registerActions, registerTools, type AxAction, type AxTool } from './ax-registry.ts';
import { LabError, readStrategy } from './strategy-lab.ts';
import { isLowGrade } from './strategy-next.ts';
import type { Rules } from './backtest.ts';

export const isScheduled = (rules: Rules | null | undefined) => !!rules?.schedule;
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type AdoptMode = 'auto' | 'alert';
export type Allocation = { mode: AdoptMode; budgetPct: number; maxPositions: number; adoptedAt: string; updatedAt: string };
export type Check = { label: string; value: number | null; target: number | null; pass: boolean };
export const modeNames: Record<AdoptMode, string> = { auto: '자동', alert: '알림' };

export async function readAllocation(c: Client, strategyId: string): Promise<Allocation | null> {
  const { rows: [a] } = await c.query<Allocation>(
    `SELECT mode,budget_pct::float8 AS "budgetPct",max_positions AS "maxPositions",adopted_at AS "adoptedAt",updated_at AS "updatedAt"
     FROM strategy_allocations WHERE strategy_id=$1`, [strategyId]);
  return a ?? null;
}

/** Why a strategy may not be adopted now, or null. The same reasons the screen shows beside a disabled button. */
export async function adoptBlock(c: Client, strategyId: string): Promise<string | null> {
  const s = await readStrategy(c, strategyId);
  if (s.status !== 'signal') return '먼저 시그널로 켜세요. 채택은 시그널이 켜진 전략만 할 수 있습니다.';
  // 정기 매수 is the owner's standing instruction, not a bet on a pattern: its backtest grade informs but does not gate it.
  // The strategy budget still caps what it may spend, and every order passes the mandate.
  if (isScheduled(s.rules)) return null;
  const grade = s.runs[0]?.grade ?? null;
  if (isLowGrade(grade)) return '최근 백테스트 신뢰도가 ' + grade + '입니다. D 이하 전략은 채택할 수 없습니다.';
  const { rows: [r] } = await c.query<{ status: string }>('SELECT status FROM recommended_strategies WHERE strategy_id=$1', [strategyId]);
  if (r?.status === 'demoted') return '추천에서 내려간 전략은 채택할 수 없습니다.';
  if (!r && !grade) return '백테스트를 한 번 돌린 뒤 채택하세요.';
  const { rows: [k] } = await c.query<{ status: string }>(
    'SELECT status FROM strategy_scorecards WHERE strategy_id=$1 AND version=$2 ORDER BY day DESC LIMIT 1', [strategyId, s.version]);
  if (k?.status === 'stop') return '실전 성적표가 정지 판정입니다. 규칙을 고친 뒤 다시 채택하세요.';
  return null;
}

function checkInput(input: { mode?: unknown; budgetPct?: unknown; maxPositions?: unknown }) {
  if (input.mode !== 'auto' && input.mode !== 'alert') throw new LabError('실행 방식은 자동 또는 알림이어야 합니다.');
  const budget = Number(input.budgetPct), max = Number(input.maxPositions);
  if (!Number.isFinite(budget) || budget <= 0 || budget > 100) throw new LabError('전략 예산은 계좌 평가액의 0% 초과 100% 이하로 정하세요.');
  if (!Number.isInteger(max) || max < 1 || max > 30) throw new LabError('동시 보유 종목 수는 1~30개로 정하세요.');
  return { mode: input.mode as AdoptMode, budgetPct: Math.round(budget * 100) / 100, maxPositions: max };
}

/** Adopts (or changes the adoption of) a strategy. Budgets of one market's adopted strategies add up to at most 100%. */
export async function adoptStrategy(c: Client, strategyId: string, input: { mode?: unknown; budgetPct?: unknown; maxPositions?: unknown }) {
  const v = checkInput(input);
  const block = await adoptBlock(c, strategyId);
  if (block) throw new LabError(block, 409);
  const s = await readStrategy(c, strategyId);
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['strategy_allocations:' + s.market]);
  const { rows: [sum] } = await c.query<{ used: number }>(
    `SELECT coalesce(sum(a.budget_pct),0)::float8 AS used FROM strategy_allocations a JOIN strategies x ON x.id=a.strategy_id
     WHERE x.market=$1 AND a.strategy_id<>$2`, [s.market, strategyId]);
  if (sum.used + v.budgetPct > 100)
    throw new LabError('같은 시장의 채택 전략 예산 합이 100%를 넘습니다(다른 전략 ' + sum.used + '% 사용 중). 예산을 ' + Math.max(0, 100 - sum.used) + '% 이하로 정하세요.', 409);
  const before = await readAllocation(c, strategyId);
  await c.query(`INSERT INTO strategy_allocations(strategy_id,mode,budget_pct,max_positions) VALUES($1,$2,$3,$4)
    ON CONFLICT(strategy_id) DO UPDATE SET mode=excluded.mode,budget_pct=excluded.budget_pct,max_positions=excluded.max_positions,updated_at=now()`,
    [strategyId, v.mode, v.budgetPct, v.maxPositions]);
  await recordEvent({ kind: before ? 'strategy.adoption_changed' : 'strategy.adopted', severity: 'notice', market: s.market, subject: 'strategy:' + strategyId,
    title: '[채택] ' + s.name + ' · ' + modeNames[v.mode] + ' · 예산 ' + v.budgetPct + '%',
    body: (v.mode === 'auto' ? '장 마감 뒤 신호가 나오면 매매 의도를 만들고, 실행 라우터가 위임 한도 안에서 자율 주문 후보로 바꿉니다.'
      : '장 마감 뒤 신호가 나오면 매매 의도를 만들고, 실행 라우터가 제안 카드로 올립니다. 확인해야 주문이 나갑니다.') + ' 동시 보유 최대 ' + v.maxPositions + '종목.',
    data: { strategy: strategyId, mode: v.mode, budgetPct: v.budgetPct, maxPositions: v.maxPositions } }, c);
  // 정기 매수 adopted after it was switched on: the buy signal already waiting for the next session becomes its first intent.
  if (!before && isScheduled(s.rules)) {
    const { rows } = await c.query<{ id: string; version: number; symbol: string; name: string; side: 'buy' | 'sell'; barDay: string; tradingDate: string;
      referencePrice: number; reason: string; checks: Check[]; quantity: number; expiresAt: Date }>(
      `SELECT id::text,version,symbol,name,side,bar_day::text AS "barDay",trading_date::text AS "tradingDate",reference_price::float8 AS "referencePrice",
         reason,checks,quantity,expires_at AS "expiresAt" FROM signals WHERE strategy_id=$1 AND version=$2 AND status='open' AND expires_at>now() ORDER BY id`, [strategyId, s.version]);
    for (const g of rows) {
      // Unadopted before routing and adopted again: the same waiting purchase comes back instead of hitting the one-intent-per-signal rule.
      if ((await c.query(`UPDATE strategy_intents SET status='new',note=NULL,mode=$2 WHERE signal_id=$1 AND status='cancelled' AND candidate_id IS NULL AND expires_at>now()`,
        [g.id, v.mode])).rowCount) continue;
      await writeIntent(c, { ...g, strategyId, strategyName: s.name, market: s.market, positionPct: s.rules.positionPct ?? null,
      expiresAt: g.expiresAt.toISOString(), quantity: g.side === 'buy' ? g.quantity : null });
    }
  }
  return readAllocation(c, strategyId);
}

/** Stops new intents; ones the router has not picked up yet are cancelled. Positions already held stay. */
export async function unadoptStrategy(c: Client, strategyId: string) {
  // The send claim holds this row lock until its order row exists, so stop and send never interleave:
  // either the order is in (and its intent stays), or the claim runs after and sees the cancellation.
  await c.query('SELECT 1 FROM settings FOR UPDATE');
  const s = await readStrategy(c, strategyId);
  const { rowCount } = await c.query('DELETE FROM strategy_allocations WHERE strategy_id=$1', [strategyId]);
  if (!rowCount) return { removed: false, cancelled: 0 };
  const cancelled = (await c.query(`UPDATE strategy_intents SET status='cancelled',note='채택 해제' WHERE strategy_id=$1 AND status='new'`, [strategyId])).rowCount ?? 0;
  // Candidates already routed but not sent stop too: the send path only takes an adopted strategy's candidate while it is adopted.
  // Proposals it left (알림·예산 초과) are dismissed as well, accepted or not: a stopped strategy sends nothing more.
  const stopped = await c.query<{ candidate_id: string }>(`UPDATE strategy_intents i SET status='cancelled',note='채택 해제 · 전송 전 취소'
    WHERE i.strategy_id=$1 AND i.status IN ('routed','proposed')
    AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.candidate_id=i.candidate_id AND o.status<>'not_sent') RETURNING i.candidate_id`, [strategyId]);
  const unsent = stopped.rowCount ?? 0;
  if (unsent) await c.query(`UPDATE order_proposals SET status='dismissed' WHERE candidate_id=ANY($1::text[]) AND status<>'dismissed'`,
    [stopped.rows.map(r => r.candidate_id)]);
  await recordEvent({ kind: 'strategy.unadopted', severity: 'notice', market: s.market, subject: 'strategy:' + strategyId,
    title: '[채택 해제] ' + s.name, body: '새 매매 의도를 만들지 않습니다. 보유 중인 종목은 그대로입니다.' + (cancelled ? ' 처리 전 의도 ' + cancelled + '건 취소.' : '') + (unsent ? ' 전송 전 후보 ' + unsent + '건 취소.' : ''),
    data: { strategy: strategyId, cancelled: cancelled + unsent } }, c);
  return { removed: true, cancelled: cancelled + unsent };
}

export type SignalForIntent = {
  id: string; strategyId: string; strategyName: string; version: number; market: Market; symbol: string; name: string; side: 'buy' | 'sell';
  barDay: string; tradingDate: string; referencePrice: number; reason: string; checks: Check[]; positionPct: number | null; expiresAt: string;
  /** 정기 매수: the fixed number of shares, instead of a weight. */
  quantity?: number | null;
};
/** Called for each new signal. Writes the intent when the strategy is adopted; returns its id or null. */
export async function writeIntent(c: Client, sig: SignalForIntent) {
  const a = await readAllocation(c, sig.strategyId);
  if (!a) return null;
  const fixed = sig.side === 'buy' && sig.quantity != null && sig.quantity > 0 ? sig.quantity : null;
  const weight = sig.side === 'buy' && !fixed ? Math.round(a.budgetPct * (sig.positionPct ?? 100)) / 100 : null;
  const { rows: [row] } = await c.query<{ id: string }>(
    `INSERT INTO strategy_intents(strategy_id,version,signal_id,mode,market,symbol,name,side,bar_day,trading_date,reference_price,weight_pct,reason,checks,expires_at,quantity)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(signal_id) DO NOTHING RETURNING id::text`,
    [sig.strategyId, sig.version, sig.id, a.mode, sig.market, sig.symbol, sig.name, sig.side, sig.barDay, sig.tradingDate, sig.referencePrice,
      weight && weight > 0 ? weight : null, sig.reason, JSON.stringify(sig.checks), sig.expiresAt, fixed]);
  if (!row) return null;
  await recordEvent({ kind: 'intent.created', severity: a.mode === 'auto' ? 'notice' : 'info', market: sig.market, subject: 'intent:' + row.id,
    title: '[매매 의도] ' + sig.name + ' ' + (sig.side === 'buy' ? '매수' : '매도') + ' · ' + sig.strategyName + ' (' + modeNames[a.mode] + ')',
    body: sig.reason + (fixed ? ' · ' + fixed + '주' : weight ? ' · 권장 비중 ' + weight + '%' : '') + ' · ' + sig.tradingDate + ' 장에 유효',
    data: { intent: row.id, signal: sig.id, strategy: sig.strategyId, mode: a.mode, side: sig.side, symbol: sig.symbol }, dedupe: 'intent:' + row.id }, c);
  return row.id;
}

export async function expireIntents(c: Client, now = new Date()) {
  return (await c.query(`UPDATE strategy_intents SET status='expired' WHERE status='new' AND expires_at <= $1`, [now])).rowCount ?? 0;
}

export async function listIntents(c: Client, q: { market?: Market | null; status?: string | null; strategyId?: string | null; limit?: number } = {}) {
  const { rows } = await c.query(
    `SELECT i.id::text,i.strategy_id::text AS "strategyId",s.name AS strategy,i.version,i.signal_id::text AS "signalId",i.mode,i.market,i.symbol,i.name,i.side,
       i.bar_day::text AS "barDay",i.trading_date::text AS "tradingDate",i.reference_price::float8 AS "referencePrice",i.weight_pct::float8 AS "weightPct",i.quantity,
       i.reason,i.checks,i.status,i.note,i.candidate_id AS "candidateId",i.routed_at AS "routedAt",i.expires_at AS "expiresAt",i.created_at AS "createdAt"
     FROM strategy_intents i JOIN strategies s ON s.id=i.strategy_id
     WHERE ($1::text IS NULL OR i.market=$1) AND ($2::text IS NULL OR i.status=$2) AND ($3::bigint IS NULL OR i.strategy_id=$3::bigint)
     ORDER BY i.created_at DESC, i.id DESC LIMIT $4`,
    [q.market ?? null, q.status ?? null, q.strategyId ?? null, Math.min(Math.max(q.limit ?? 50, 1), 200)]);
  return rows;
}

/** Adopted strategies with budget use per market, for the 운용 중 전략 view and the gate's budget partition. */
export async function listAllocations(c: Client = db) {
  const { rows } = await c.query(
    `SELECT a.strategy_id::text AS "strategyId",s.name,s.market,s.status,a.mode,a.budget_pct::float8 AS "budgetPct",a.max_positions AS "maxPositions",
       a.adopted_at AS "adoptedAt",(SELECT count(*)::int FROM strategy_intents i WHERE i.strategy_id=a.strategy_id AND i.status='new') AS "pendingIntents"
     FROM strategy_allocations a JOIN strategies s ON s.id=a.strategy_id ORDER BY s.market, a.adopted_at`);
  const used = (m: Market) => Math.round(rows.filter((r) => r.market === m).reduce((x, r) => x + r.budgetPct, 0) * 100) / 100;
  return { items: rows, used: { KR: used('KR'), US: used('US') } };
}

const intentsTool: AxTool<{ market?: 'KR' | 'US'; status?: string }> = {
  name: 'strategy_intents',
  description: '채택한 전략이 장 마감 뒤 만든 매매 의도 목록과 채택 전략별 예산. 의도마다 실행 방식(자동·알림), 권장 비중, 근거 시그널, 조건 체크리스트(조건, 값, 기준, 충족)와 처리 상태가 있습니다. "왜 이 주문이 나왔어?"에 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] },
    status: { type: 'string', enum: ['new', 'routed', 'proposed', 'held', 'expired', 'cancelled'] } }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => ({ intents: await listIntents(db, { market: i.market ?? null, status: i.status ?? null, limit: 30 }), allocations: await listAllocations(db) }),
};
registerTools(intentsTool);

const adoptAction: AxAction<{ strategyId: string; mode: AdoptMode; budgetPct: number; maxPositions: number }> = {
  name: 'strategy_adopt',
  description: '시그널이 켜진 전략을 자동매매에 채택하거나 채택 조건(실행 방식, 전략 예산 %, 동시 보유 종목 수)을 바꿉니다. 자동은 위임 한도 안에서 건별 승인 없이 주문 후보가 되고, 알림은 제안 카드로만 올라옵니다.',
  input: { type: 'object', properties: {
    strategyId: { type: 'string', pattern: '^[0-9]{1,18}$' }, mode: { type: 'string', enum: ['auto', 'alert'] },
    budgetPct: { type: 'number', minimum: 1, maximum: 100 }, maxPositions: { type: 'integer', minimum: 1, maximum: 30 } },
    required: ['strategyId', 'mode', 'budgetPct', 'maxPositions'], additionalProperties: false },
  moneyMoving: true,
  draft: async (i) => {
    const block = await adoptBlock(db, i.strategyId).catch((e) => (e instanceof Error ? e.message : '전략을 찾을 수 없습니다.'));
    if (block) return block;
    const s = await readStrategy(db, i.strategyId);
    return { title: s.name + ' 채택 · ' + modeNames[i.mode], confirmLabel: '승인 · 채택', expiresSec: 300,
      description: '전략 예산 계좌 평가액의 ' + i.budgetPct + '%, 동시 보유 최대 ' + i.maxPositions + '종목. ' +
        (i.mode === 'auto' ? '장 마감 뒤 신호가 나오면 위임 한도 안에서 건별 승인 없이 주문 후보가 됩니다.' : '신호는 제안 카드로만 올라오고, 확인해야 주문이 나갑니다.') +
        ' 이미 보유한 종목과 다른 전략은 바뀌지 않습니다.' };
  },
  execute: async (i) => {
    try {
      const a = await transaction((c) => adoptStrategy(c, i.strategyId, i));
      return '채택했습니다: ' + modeNames[a!.mode] + ' · 예산 ' + a!.budgetPct + '% · 최대 ' + a!.maxPositions + '종목.';
    } catch (e) { if (e instanceof LabError) throw new AxActionError(e.message); throw e; }
  },
};
registerActions(adoptAction);
