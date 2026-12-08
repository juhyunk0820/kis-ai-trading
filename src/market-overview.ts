// 시장 개관: breadth, heatmap, index contribution, sector ranking and new highs from stored daily bars.
// Every figure covers only the instruments whose newest stored close is the market's newest day; coverage says how many.
import type { PoolClient } from 'pg';
import type { Market } from './kis/types.ts';
import { db } from './db.ts';
import { registerTools, type AxTool } from './ax-registry.ts';

export const highWindow = 60;
type Row = {
  symbol: string; name: string; exchange: string; sector: string | null; cap: number | null;
  closes: number[]; volumes: (number | null)[];
};
export type OverviewStock = { symbol: string; name: string; exchange: string; changePct: number; weight: number; sector: string | null };
const pct = (a: number | undefined, b: number | undefined) => (a !== undefined && b !== undefined && b > 0 ? (a / b - 1) * 100 : null);
const round = (v: number, d = 2) => Number(v.toFixed(d));

/** Pure part, tested without a database. */
/**
 * 업종 흐름: the last 5 sessions against the 20-session pace. 'rising' when the week runs clearly ahead of the month's
 * average week (a sector turning up), 'fading' when it clearly lags, otherwise 'steady'. Needs both numbers.
 */
export function sectorFlow(c5: number | null, c20: number | null): 'rising' | 'fading' | 'steady' | null {
  if (c5 === null || c20 === null) return null;
  const pace = c20 / 4;
  if (c5 - pace >= 1.5) return 'rising';
  if (c5 - pace <= -1.5) return 'fading';
  return 'steady';
}
export function summarize(market: Market, rows: Row[], total: number, day: string | null, sectorName: (code: string, exchange: string) => string) {
  const stocks: Array<OverviewStock & { change5: number | null; change20: number | null; high: boolean; low: boolean; surge: number | null; volume: number | null; close: number }> = [];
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
      changePct: round(change), weight, change5: r.closes.length > 5 ? pct(r.closes[0], r.closes[5]) : null, change20: r.closes.length > 20 ? pct(r.closes[0], r.closes[20]) : null,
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
    const c1 = avg((s) => s.changePct), c5 = avg((s) => s.change5), c20 = avg((s) => s.change20);
    return { code, exchange, name: sectorName(code, exchange), count: members.length, weight: w,
      change1dPct: c1, change5dPct: c5, change20dPct: c20, leader: leader.name,
      upShare: Math.round((members.filter((s) => s.changePct > 0).length / members.length) * 100),
      flow: sectorFlow(c5, c20),
      members: [...members].sort((a, b) => b.weight - a.weight).slice(0, 10).map(pick) };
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
  if (hit && Date.now() - hit.at < maxAgeMs) return withMine(client, hit.value);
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
  return withMine(client, value);
}
/**
 * Adds what is the owner's own to each sector row: holdings in it and today's market signals (buy/sell) of its members.
 * Kept out of the cached part so a new fill or signal shows at once.
 */
export async function withMine(client: Pick<PoolClient, 'query'>, o: Overview) {
  if (!o.day || !o.sectors.length) return { ...o, sectors: o.sectors.map((g) => ({ ...g, held: [] as string[], signals: { buy: 0, sell: 0 } })) };
  const [val, sig] = await Promise.all([
    client.query<{ holdings: unknown }>('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1'),
    client.query<{ symbol: string; side: 'buy' | 'sell' }>('SELECT symbol,side FROM market_signals WHERE market=$1 AND day=$2::date', [o.market, o.day]),
  ]);
  const held = new Map<string, string>();
  for (const h of (Array.isArray(val.rows[0]?.holdings) ? val.rows[0].holdings : []) as { symbol?: string; name?: string; market?: string }[])
    if (h?.symbol && (!h.market || h.market === o.market)) held.set(h.symbol, h.name || h.symbol);
  const signals = new Map<string, { buy: number; sell: number }>();
  for (const r of sig.rows) { const v = signals.get(r.symbol) ?? { buy: 0, sell: 0 }; v[r.side]++; signals.set(r.symbol, v); }
  const symbolsOf = await sectorSymbols(client, o.market);
  return {
    ...o,
    sectors: o.sectors.map((g) => {
      const syms = symbolsOf.get(g.exchange + ':' + g.code) ?? [];
      const sum = { buy: 0, sell: 0 };
      for (const sym of syms) { const v = signals.get(sym); if (v) { sum.buy += v.buy; sum.sell += v.sell; } }
      return { ...g, held: syms.filter((x) => held.has(x)).map((x) => held.get(x)!), signals: sum };
    }),
  };
}
async function sectorSymbols(client: Pick<PoolClient, 'query'>, market: Market) {
  const { rows } = await client.query<{ key: string; symbols: string[] }>(
    `SELECT i.exchange || ':' || m.sector_large AS key, array_agg(i.symbol) AS symbols FROM instruments i
     JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol WHERE i.market=$1 AND i.active AND m.sector_large IS NOT NULL
     GROUP BY 1`, [market]);
  return new Map(rows.map((r) => [r.key, r.symbols]));
}

const sectorTool: AxTool<{ market: 'KR' | 'US' }> = {
  name: 'sector_ranking',
  description: '업종 흐름: 저장된 일봉으로 낸 업종별 1·5·20일 수익률(국내는 시가총액 가중), 상승 종목 비율, 흐름(rising 최근 5일이 20일 평균보다 강함 / fading 약함 / steady), 대장주, 오너 보유 종목, 오늘 시장 신호(매수·매도) 수. 어느 업종이 강한지, 내 보유 업종이 어떤지 물을 때 씁니다. 국내만 업종 이름이 있습니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, required: ['market'], additionalProperties: false },
  run: async (i) => {
    const o = await marketOverview(db, i.market);
    return { market: o.market, day: o.day, source: o.source,
      sectors: o.sectors.slice(0, 20).map(({ members, weight, ...g }) => ({ ...g, top: members.slice(0, 3).map((m) => m.name + ' ' + m.changePct + '%') })) };
  },
};
registerTools(sectorTool);
