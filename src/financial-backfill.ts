import type { PoolClient } from 'pg';
import type { Market } from './kis/types.ts';
import type { Mode } from './config.ts';
import { financialCacheDays, financialHealth } from './financials.ts';
import { marketClock } from './market-calendar.ts';

type Client = Pick<PoolClient, 'query'>;
type Options = { mode: Mode; dartKey?: string; secAgent?: string | null };
type Progress = { status: string; message: string; total?: number; ready?: number; unavailable?: number };
type Cursor = { next: number; failures: number; deferred: Map<string,number> };
const minute = 60_000;
const newCursor = (): Cursor => ({ next: 0, failures: 0, deferred: new Map() });
function offHours(market: Market, now: Date) {
  return ['closed','post'].includes(marketClock(market,now).phase);
}

// One small work unit per market per pass. The worker owns and serialises this
// collector separately from trading. The permanent cache survives restarts.
export function financialCollector(
  client: Client,
  publish: (key: string, progress: Progress) => Promise<void>,
  clock: () => Date = () => new Date(),
  fetcher: typeof fetch = fetch,
) {
  const cursors = { KR: newCursor(), US: newCursor() };
  return async function collect(options: Options, signal: AbortSignal) {
    if (options.mode !== 'paper') return;
    for (const market of ['KR','US'] as const) {
      const now = clock(), state = cursors[market];
      if (signal.aborted) return;
      if (+now < state.next) continue;
      state.next = +now + minute;
      const report = async (value: Progress) => {
        if (!signal.aborted) await publish('financial-backfill-' + market, value);
      };
      try {
        const settings = (await client.query('SELECT settings FROM strategy_revisions WHERE market=$1 ORDER BY version DESC LIMIT 1',[market])).rows[0]?.settings;
        const weights = settings?.scoring?.weights;
        if (settings?.ranking !== 'weighted' || !(weights?.financial > 0 || (market === 'US' && weights?.size > 0))) {
          await report({status:'disabled',message:'재무 기준 미사용'});
          continue;
        }
        if (!offHours(market,now)) {
          await report({status:'paused',message:'장외 수집 시간 대기'});
          continue;
        }
        if (market === 'KR' ? !/^[0-9A-Za-z]{40}$/.test(options.dartKey ?? '') : !options.secAgent?.trim()) {
          await report({status:'credentials',message: market === 'KR' ? 'OpenDART 키 등록 대기' : 'SEC 조회용 연락처 등록 대기'});
          continue;
        }
        for (const [symbol,until] of state.deferred) if (+now >= until) state.deferred.delete(symbol);
        const cutoff = new Date(+now - financialCacheDays * 86400_000);
        const { rows:[batch] } = await client.query(`
          WITH universe AS MATERIALIZED (
            SELECT i.symbol, f.fetched_at > $2 AS fresh, f.data IS NOT NULL AS available
            FROM instruments i LEFT JOIN financial_snapshots f USING(market,symbol)
            WHERE i.market=$1 AND i.active
          ), holding AS (
            SELECT h->>'symbol' AS symbol FROM (SELECT holdings FROM valuations WHERE as_of<=$3 ORDER BY as_of DESC LIMIT 1) v
            CROSS JOIN LATERAL jsonb_array_elements(v.holdings) h WHERE h->>'market'=$1 AND (h->>'quantity')::numeric>0
          )
          SELECT count(*)::int AS total, count(*) FILTER (WHERE fresh AND available)::int AS ready,
            count(*) FILTER (WHERE fresh AND NOT available)::int AS unavailable,
            (SELECT u.symbol FROM universe u LEFT JOIN LATERAL (
               SELECT close*volume AS turnover FROM daily_prices p
               WHERE p.market=$1 AND p.symbol=u.symbol AND p.day<=$5::date ORDER BY day DESC LIMIT 1
             ) d ON true WHERE u.fresh IS NOT TRUE AND NOT u.symbol=ANY($4::text[])
             ORDER BY EXISTS(SELECT FROM holding WHERE symbol=u.symbol) DESC,d.turnover DESC NULLS LAST,u.symbol LIMIT 1) AS symbol
          FROM universe`,[market,cutoff,now,[...state.deferred.keys()],marketClock(market,now).date]);
        const {symbol,total,ready,unavailable} = batch;
        if (!symbol) {
          state.next = +now + 5*minute;
          await report({status:'idle',message:'다음 재무 자료 갱신 대기',total,ready,unavailable});
          continue;
        }
        if (signal.aborted || !offHours(market,clock())) continue;
        const result = await financialHealth(client,market,symbol,{ ...options,now,fetcher,signal });
        if (signal.aborted) return;
        if (!result.fetchedAt) {
          state.deferred.set(symbol,+now + 30*minute);
          throw Error('retry');
        }
        // When the provider has no report for a previously positive cache
        // entry, keep its original date and don't retry it every turn.
        if (!result.statements) state.deferred.set(symbol,+now + 12*60*minute);
        state.failures = 0;
        state.next = +clock() + 15_000;
        await report({status:'collecting',message:'재무 자료 순차 수집 중',total,
          ready:ready+Number(!!result.statements),unavailable:unavailable+Number(!result.statements)});
      } catch {
        if (signal.aborted) return;
        state.next = +clock() + Math.min(60, 2 ** Math.min(6,state.failures++))*minute;
        await report({status:'retry',message:'공식 재무 자료 수집 재시도 대기'});
      }
    }
  };
}
