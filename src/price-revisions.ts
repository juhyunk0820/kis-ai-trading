import type { DailyPrice, Market } from './kis/types.ts';
import { marketClock } from './market-calendar.ts';
import { atomic } from './db.ts';
import type { QueryClient } from './quote-store.ts';

type Price = Pick<DailyPrice, 'tradingDate' | 'open' | 'close'>;
type Source = 'kis.daily' | 'kis.chart' | 'kis.indexDaily';

/** Check each exchange day, including short sessions. The timestamp of a cache write
 * cannot make a forming bar, holiday or unknown calendar day usable for evaluation. */
export function closedPrices(market: Market, prices: Price[], asOf: Date) {
  const result = [];
  for (const p of prices) {
    if (!Number.isFinite(p.close) || p.close <= 0) continue;
    const day = p.tradingDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    // Noon UTC is the same local calendar date in both Seoul and New York.
    const noon = new Date(day + 'T12:00:00Z');
    if (!Number.isFinite(+noon)) continue;
    const session = marketClock(market, noon);
    if (session.date !== day || !session.close || !(Date.parse(session.close) <= +asOf)) continue;
    const open = p.open != null && Number.isFinite(p.open) && p.open > 0 ? p.open : null;
    result.push({ day, open, close: p.close, session_close: session.close });
  }
  return result;
}

/** The caller has already upserted and locked these daily cache rows in this transaction.
 * A separate statement sees the last committed revision even after waiting for another
 * writer. Use the response itself, never an open coalesced from an older cached bar. */
export async function appendPriceRevisions(
  c: QueryClient, market: Market, symbol: string, prices: Price[], source: Source,
  asOf: Date, observedAt: Date = asOf,
) {
  const rows = closedPrices(market, prices, new Date(Math.min(+asOf, +observedAt)));
  if (!rows.length) return;
  const index = source === 'kis.indexDaily';
  try {
    await atomic(c, tx => tx.query(
      `INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
     SELECT $1,$2,$3,p.day,coalesce(prev.revision,0)+1,p.session_close,$5,p.open,p.close,$6,$7
       FROM jsonb_to_recordset($4) AS p(day date,open numeric,close numeric,session_close timestamptz)
       LEFT JOIN LATERAL (
         SELECT revision,observed_at,open,close,session_close FROM price_revisions
         WHERE market=$1 AND kind=$2 AND symbol=$3 AND day=p.day ORDER BY revision DESC LIMIT 1
       ) prev ON true
      WHERE prev.revision IS NULL OR (prev.observed_at <= $5 AND
        (prev.open,prev.close,prev.session_close) IS DISTINCT FROM (p.open,p.close,p.session_close))`,
      [market, index ? 'index' : 'stock', symbol, JSON.stringify(rows), observedAt, source, index ? 'index' : 'adjusted'],
    ));
  } catch {
    // The savepoint protects the original market-data writer if evaluation storage fails.
    console.warn('장후 가격 이력 저장 누락 · ' + market + ' ' + source + ' ' + symbol);
  }
}
