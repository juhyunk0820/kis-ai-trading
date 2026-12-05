import {createHash} from 'node:crypto';
import type pg from 'pg';
import type {BrokerOrder} from './kis/types.ts';

/** Called inside the reconciliation transaction for broker rows without a unique local receipt. */
export async function recordExternal(c: pg.PoolClient, row: BrokerOrder, date: string): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || row.tradingDate !== date.replaceAll('-','') ||
      !row.brokerOrderId || !row.symbol || !(row.orderedQuantity > 0) || !Number.isFinite(row.orderedQuantity) ||
      !Number.isFinite(row.filledQuantity) || row.filledQuantity < 0 || row.filledQuantity > row.orderedQuantity) {
    throw new Error('증권사 주문 관측 식별 또는 수량 오류');
  }
  const key = [row.market,date,row.brokerOrderId], branch = row.branch || null;
  const canonical=(id:string)=>/^\d+$/u.test(id)?id.replace(/^0+(?=\d)/u,''):id;
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([row.market,date,canonical(row.brokerOrderId)])]);
  const local = await c.query(`SELECT broker_id,branch,symbol,side,quantity FROM orders
    WHERE market=$1 AND trading_date=$2 AND ((kis_broker_key(broker_id)=kis_broker_key($3) AND ($4::text IS NULL OR branch IS NULL OR kis_broker_key(branch)=kis_broker_key($4)))
    OR (status IN ('sending','uncertain') AND symbol=$5 AND side=$6 AND quantity=$7)) FOR SHARE`,
    [...key,branch,row.symbol,row.side,row.orderedQuantity]);
  if (local.rows.some(r=>r.broker_id && canonical(r.broker_id)===canonical(row.brokerOrderId) && r.symbol === row.symbol && r.side === row.side &&
      Number(r.quantity) === row.orderedQuantity && branch !== null && r.branch && canonical(r.branch)===canonical(branch))) return;
  const observed = (await c.query(`SELECT * FROM external_order_observations WHERE market=$1 AND trading_date=$2
    AND kis_broker_key(broker_id)=kis_broker_key($3)
      AND (kis_broker_key(branch)=kis_broker_key($4) OR branch IS NULL OR $4::text IS NULL) FOR UPDATE`,[...key,branch])).rows;
  const matching = observed.filter(r => r.symbol === row.symbol && r.side === row.side && Number(r.quantity) === row.orderedQuantity);
  const prior = matching.find(r => r.branch === branch) ?? (matching.length === 1 ? matching[0] : null);
  const id = prior?.id ?? createHash('sha256').update(JSON.stringify([...key,branch,row.symbol,row.side,row.orderedQuantity])).digest('hex');
  const resolvedBranch: string|null = branch ?? prior?.branch ?? null;
  const classified = resolvedBranch !== null && row.status !== 'unknown' && !local.rowCount &&
    !observed.some(r => r.id !== id) ? 'external' : 'unresolved';
  if (prior && Number(prior.filled) > row.filledQuantity) return;
  const terminal = prior && ['filled','cancelled','rejected'].includes(prior.status);
  const status = terminal && row.status !== 'filled' ? prior.status : row.status;
  if (prior && prior.status !== 'unknown' && status === 'unknown') return;
  const values = [id,...key,resolvedBranch,row.symbol,row.side,row.orderedQuantity,row.limitPrice ?? null,
    row.filledQuantity,row.filledAmount,status,classified];
  await c.query(`INSERT INTO external_order_observations
    (id,market,trading_date,broker_id,branch,symbol,side,quantity,limit_price,filled,filled_amount,status,classification)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT (id) DO UPDATE SET branch=excluded.branch,filled=excluded.filled,
      filled_amount=CASE WHEN excluded.filled=external_order_observations.filled THEN
        coalesce(excluded.filled_amount,external_order_observations.filled_amount) ELSE excluded.filled_amount END,
      limit_price=coalesce(excluded.limit_price,external_order_observations.limit_price),status=excluded.status,
      classification=excluded.classification,last_seen=now()`, values);
  if (classified !== 'external') return;
  const action = row.side === 'buy' ? '매수' : '매도', currency = row.market === 'KR' ? 'KRW' : 'USD';
  const amount = row.filledAmount ?? (prior && Number(prior.filled) === row.filledQuantity ? prior.filled_amount : null);
  const detail = `KIS 계좌조회 · ${row.market} ${row.symbol} ${action} · ${date} 주문 ${row.brokerOrderId} · 누적 ${row.filledQuantity}/${row.orderedQuantity}주 · 체결대금 ${amount ?? '미제공'}${amount == null ? '' : ' '+currency}`;
  await c.query(`INSERT INTO journal(event_key,external_order_id,occurred_at,event,detail) VALUES($1,$2,now(),$3,$4)
    ON CONFLICT(event_key) DO UPDATE SET detail=excluded.detail`,
    ['external-'+id+'-'+status+'-'+row.filledQuantity,id,'계좌 외부 주문 · '+status,detail]);
}
