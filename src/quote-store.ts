import type pg from 'pg';
import type {Quote} from './kis/types.ts';

export type QualityQuote = Quote & {name?:string;quality?:string};
export type QueryClient = Pick<pg.PoolClient,'query'>;

export async function writeQuoteBatch(client: QueryClient, orderedQuotes: readonly QualityQuote[]) {
  const items = [];
  const ordinals = new Map<string,number>();
  for (const q of orderedQuotes) {
    if (!Number.isFinite(q.price) || q.price <= 0 || !Number.isFinite(Date.parse(q.receivedAt)) ||
        (q.sourceTime !== null && !Number.isFinite(Date.parse(q.sourceTime)))) continue;
    const key = JSON.stringify([q.market,q.symbol,q.receivedAt]);
    const ordinal = q.sequence ?? ((ordinals.get(key) ?? -1) + 1);
    if (!Number.isSafeInteger(ordinal) || ordinal < 0) throw new Error('시세 수신 순서 오류');
    ordinals.set(key,ordinal);
    items.push({market:q.market,symbol:q.symbol,name:q.name ?? q.symbol,price:q.price,currency:q.currency,
      quality:q.quality ?? (q.kind === 'index' ? '지수 구독' : q.kind === 'trade' ? '체결 구독' : '최근 조회'),
      as_of:q.receivedAt,source_time:q.sourceTime,tick_no:ordinal,
      daily_change_pct:q.kind==='index' && Number.isFinite(q.changePercent) ? q.changePercent : null});
  }
  if (!items.length) return;
  await client.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_time,tick_no,source_day,daily_change_pct)
    SELECT market,symbol,name,price,currency,quality,as_of,source_time,tick_no,
      CASE WHEN currency='POINT' THEN (source_time AT TIME ZONE CASE WHEN market='KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date END,
      daily_change_pct FROM jsonb_to_recordset($1)
      AS q(market text,symbol text,name text,price numeric,currency text,quality text,as_of timestamptz,source_time timestamptz,tick_no bigint,daily_change_pct numeric)
    ON CONFLICT DO NOTHING`,[JSON.stringify(items)]);
}
