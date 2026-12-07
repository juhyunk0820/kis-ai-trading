// 시장 개관: breadth, heatmap, index contribution, sector ranking and new highs from stored daily bars.
// Every figure covers only the instruments whose newest stored close is the market's newest day; coverage says how many.
import type { PoolClient } from 'pg';
import type { Market } from './kis/types.ts';

export const highWindow = 60;
type Row = {
  symbol: string; name: string; exchange: string; sector: string | null; cap: number | null;
  closes: number[]; volumes: (number | null)[];
};
export type OverviewStock = { symbol: string; name: string; exchange: string; changePct: number; weight: number; sector: string | null };
const pct = (a: number | undefined, b: number | undefined) => (a !== undefined && b !== undefined && b > 0 ? (a / b - 1) * 100 : null);
const round = (v: number, d = 2) => Number(v.toFixed(d));

/** Pure part, tested without a database. */
export function summarize(market: Market, rows: Row[], total: number, day: string | null, sectorName: (code: string, exchange: string) => string) {
  const stocks: Array<OverviewStock & { change20: number | null; high: boolean; low: boolean; surge: number | null; volume: number | null; close: number }> = [];
  for (const r of rows) {
    const change = pct(r.closes[0], r.closes[1]);
    if (change === null) continue;
    const volume = r.volumes[0] ?? null;
    // KR is weighted by market cap from the KIS master; US has no cap there, so traded value stands in.
    // A KR stock without a cap is left out of the weighted views rather than mixing the two measures.
    const weight = market === 'KR' ? r.cap ?? 0 : volume !== null ? r.closes[0] * volume : 0;
    const history = r.closes.length >= highWindow;
    const window = r.closes.slice(0, highWindow);
    const past = r.volumes.slice(1, 21).filter((v): v is number => v !== null && v > 0);
    const average = past.length >= 10 ? past.reduce((a, b) => a + b, 0) / past.length : null;
    stocks.push({
      symbol: r.symbol, name: r.name, exchange: r.exchange, sector: r.sector, close: r.closes[0], volume,
      changePct: round(change), weight, change20: r.closes.length > 20 ? pct(r.closes[0], r.closes[20]) : null,
      high: history && r.closes[0] >= Math.max(...window), low: history && r.closes[0] <= Math.min(...window),
      surge: average && volume !== null ? round(volume / average, 1) : null,
    });
  }
  const up = stocks.filter((s) => s.changePct > 0).length, down = stocks.filter((s) => s.changePct < 0).length;
  const byWeight = [...stocks].filter((s) => s.weight > 0).sort((a, b) => b.weight - a.weight);
  const pick = (s: (typeof stocks)[number]): OverviewStock =>
    ({ symbol: s.symbol, name: s.name, exchange: s.exchange, changePct: s.changePct, weight: s.weight, sector: s.sector });

  // Contribution to a cap-weighted proxy of each exchange's index, in percentage points.
  const contribution = market !== 'KR' ? null : Object.fromEntries((['KOSPI', 'KOSDAQ'] as const).map((exchange) => {
    const members = byWeight.filter((s) => s.exchange === exchange);
    const cap = members.reduce((a, s) => a + s.weight / (1 + s.changePct / 100), 0);
    const items = members.map((s) => ({ ...pick(s), points: cap ? round(((s.weight / (1 + s.changePct / 100)) * (s.changePct / 100) / cap) * 100, 3) : 0 }));
    const sorted = [...items].sort((a, b) => b.points - a.points);
    return [exchange, { members: members.length, total: round(items.reduce((a, s) => a + s.points, 0), 2),
      up: sorted.filter((s) => s.points > 0).slice(0, 8), down: sorted.filter((s) => s.points < 0).reverse().slice(0, 8) }];
  }));

  const groups = new Map<string, typeof stocks>();
  for (const s of stocks) if (s.sector) groups.set(s.exchange + ':' + s.sector, [...(groups.get(s.exchange + ':' + s.sector) ?? []), s]);
  const sectors = [...groups].map(([key, members]) => {
    const [exchange, code] = key.split(':');
    const w = members.reduce((a, s) => a + (s.weight || 1), 0);
    const avg = (f: (s: (typeof stocks)[number]) => number | null) => {
      const valid = members.filter((s) => f(s) !== null);
      const ww = valid.reduce((a, s) => a + (s.weight || 1), 0);
      return valid.length && ww ? round(valid.reduce((a, s) => a + f(s)! * (s.weight || 1), 0) / ww) : null;
    };
    const leader = [...members].sort((a, b) => b.weight - a.weight)[0];
    return { code, exchange, name: sectorName(code, exchange), count: members.length, weight: w,
      change1dPct: avg((s) => s.changePct), change20dPct: avg((s) => s.change20), leader: leader.name };
  }).filter((g) => g.count >= 2).sort((a, b) => (b.change1dPct ?? -Infinity) - (a.change1dPct ?? -Infinity));

  const list = (f: (s: (typeof stocks)[number]) => boolean, sort: (a: (typeof stocks)[number], b: (typeof stocks)[number]) => number) =>
    stocks.filter(f).sort(sort).slice(0, 12).map((s) => ({ ...pick(s), close: s.close, surge: s.surge }));
  return {
    market, day, source: '저장된 KIS 일봉' + (market === 'KR' ? ' · KIS 종목 마스터 시가총액·업종' : ' · 비중은 거래대금 기준'),
    coverage: { measured: stocks.length, total },
    breadth: { up, down, flat: stocks.length - up - down },
    heatmap: byWeight.slice(0, 40).map(pick),
    contribution,
    sectors: sectors.slice(0, 30),
    highs: { window: highWindow,
      high: list((s) => s.high, (a, b) => b.changePct - a.changePct),
      low: list((s) => s.low, (a, b) => a.changePct - b.changePct),
      surge: list((s) => (s.surge ?? 0) >= 3, (a, b) => (b.surge ?? 0) - (a.surge ?? 0)) },
  };
}
export type Overview = ReturnType<typeof summarize>;

const cache = new Map<Market, { at: number; value: Overview }>();
export async function marketOverview(client: Pick<PoolClient, 'query'>, market: Market, maxAgeMs = 10 * 60_000) {
  const hit = cache.get(market);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
  const day = (await client.query<{ day: string | null }>('SELECT max(day)::text AS day FROM daily_prices WHERE market=$1', [market])).rows[0].day;
  const total = (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM instruments WHERE market=$1 AND active', [market])).rows[0].n;
  const { rows } = day ? await client.query<Row>(
    `SELECT i.symbol,i.name,i.exchange,m.sector_large AS sector,m.market_cap_krw::float8 AS cap,
       d.closes,d.volumes
     FROM instruments i LEFT JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol
     CROSS JOIN LATERAL (SELECT array_agg(close::float8 ORDER BY day DESC) AS closes,array_agg(volume::float8 ORDER BY day DESC) AS volumes,
       max(day) AS last FROM (SELECT day,close,volume FROM daily_prices p WHERE p.market=i.market AND p.symbol=i.symbol
       ORDER BY day DESC LIMIT $3) x) d
     WHERE i.market=$1 AND i.active AND d.last=$2::date`,
    [market, day, highWindow],
  ) : { rows: [] as Row[] };
  const names = (await client.query<{ division: string; code: string; name: string }>('SELECT division,code,name FROM sector_codes')).rows;
  // The KIS sector master is split by a division digit; 0 is taken as KOSPI and 1 as KOSDAQ until checked on a real file.
  const sectorName = (code: string, exchange: string) =>
    (names.find((n) => n.code === code && n.division === (exchange === 'KOSDAQ' ? '1' : '0')) ?? names.find((n) => n.code === code))?.name ?? '업종 ' + code;
  const value = summarize(market, market === 'US' ? rows.map((r) => ({ ...r, sector: null })) : rows, total, day, sectorName);
  cache.set(market, { at: Date.now(), value });
  return value;
}
