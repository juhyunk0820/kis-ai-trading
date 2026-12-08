// 시장 온도계 (시그널·전략 5단계). 시장 폭 다섯 가지와 지수 변동성을 각자 지난 1년 안의 위치(백분위)로 바꿔 평균한 0~100 점수.
// 0에 가까우면 공포(팔자가 많고 지수가 약함), 100에 가까우면 탐욕. 모든 숫자는 저장된 일봉에서 계산하고 외부 지표는 쓰지 않는다.
// 예측이 아니라 지금 시장이 지난 1년에 비해 어디쯤인지를 보여 준다.
import type { PoolClient } from 'pg';
import { db } from './db.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
const lookbackDays = 400;      // 매번 다시 계산하는 범위(과거 일봉 채우기로 옛날 날의 종목 수가 늘어나므로)
const minMeasured = 20;        // 이보다 적은 종목으로 잰 날은 온도에 쓰지 않는다
const window = 250;            // 백분위를 잴 기간(거래일)
const minHistory = 60;         // 이만큼 쌓여야 그 항목의 백분위를 낸다
export const mainIndex: Record<Market, 'KOSPI' | 'SP500'> = { KR: 'KOSPI', US: 'SP500' };

/** Recomputes breadth for the last lookbackDays of stored bars. One SQL pass with window functions per market. */
export async function computeBreadth(market: Market, now = new Date(), c: Client = db) {
  const since = new Date(+now - lookbackDays * 86_400_000).toISOString().slice(0, 10);
  const { rowCount } = await c.query(
    `WITH p AS (
       SELECT symbol, day, close,
         lag(close) OVER w AS prev,
         avg(close) OVER (w ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) AS sma20, count(*) OVER (w ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) AS n20,
         avg(close) OVER (w ROWS BETWEEN 59 PRECEDING AND CURRENT ROW) AS sma60, count(*) OVER (w ROWS BETWEEN 59 PRECEDING AND CURRENT ROW) AS n60,
         max(close) OVER (w ROWS BETWEEN 59 PRECEDING AND 1 PRECEDING) AS hi, min(close) OVER (w ROWS BETWEEN 59 PRECEDING AND 1 PRECEDING) AS lo
       FROM daily_prices WHERE market=$1 AND day >= $2::date - 120
       WINDOW w AS (PARTITION BY symbol ORDER BY day))
     INSERT INTO market_breadth(market,day,measured,up,down,base20,above20,base60,above60,highs,lows,computed_at)
     SELECT $1, day, count(*) FILTER (WHERE prev IS NOT NULL), count(*) FILTER (WHERE close>prev), count(*) FILTER (WHERE close<prev),
       count(*) FILTER (WHERE n20=20), count(*) FILTER (WHERE n20=20 AND close>sma20),
       count(*) FILTER (WHERE n60=60), count(*) FILTER (WHERE n60=60 AND close>sma60),
       count(*) FILTER (WHERE n60=60 AND close>hi), count(*) FILTER (WHERE n60=60 AND close<lo), now()
     FROM p WHERE day >= $2::date GROUP BY day
     ON CONFLICT(market,day) DO UPDATE SET measured=excluded.measured,up=excluded.up,down=excluded.down,base20=excluded.base20,above20=excluded.above20,
       base60=excluded.base60,above60=excluded.above60,highs=excluded.highs,lows=excluded.lows,computed_at=excluded.computed_at`,
    [market, since]);
  return rowCount ?? 0;
}

type Breadth = { day: string; measured: number; up: number; down: number; base20: number; above20: number; base60: number; above60: number; highs: number; lows: number };
type Component = { key: string; label: string; value: number | null; unit: string; pct: number | null; text: string };
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Share of the trailing values at or below the last one, 0~100. */
export function percentile(series: (number | null)[], at: number) {
  const past = series.slice(Math.max(0, at - window + 1), at + 1).filter((v): v is number => v != null);
  const v = series[at];
  if (v == null || past.length < minHistory) return null;
  return Math.round((past.filter((x) => x <= v).length / past.length) * 100);
}
export const labelOf = (score: number) => (score < 20 ? '극단적 공포' : score < 40 ? '공포' : score < 60 ? '중립' : score < 80 ? '탐욕' : '극단적 탐욕');

/** Pure part: breadth rows (oldest first) and index closes by day → the temperature for every day that has enough history. */
export function temperatureSeries(rows: Breadth[], index: Map<string, number>) {
  const days = rows.map((r) => r.day);
  const ratio = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
  const above20 = rows.map((r) => (r.base20 >= minMeasured ? ratio(r.above20, r.base20) : null));
  const above60 = rows.map((r) => (r.base60 >= minMeasured ? ratio(r.above60, r.base60) : null));
  const highLow = rows.map((r) => (r.base60 >= minMeasured ? ratio(r.highs - r.lows, r.base60) : null));
  const adv = rows.map((_, i) => {
    const part = rows.slice(Math.max(0, i - 9), i + 1);
    const n = part.reduce((a, r) => a + r.measured, 0);
    return part.length === 10 && n > 0 ? ((part.reduce((a, r) => a + r.up - r.down, 0)) / n) * 100 : null;
  });
  const closes = days.map((d) => index.get(d) ?? null);
  const trend = closes.map((c, i) => {
    const part = closes.slice(Math.max(0, i - 124), i + 1).filter((v): v is number => v != null);
    return c != null && part.length >= 100 ? (c / (part.reduce((a, b) => a + b, 0) / part.length) - 1) * 100 : null;
  });
  const calm = closes.map((_, i) => {
    const part = closes.slice(Math.max(0, i - 20), i + 1);
    if (part.length < 21 || part.some((v) => v == null)) return null;
    const rets = part.slice(1).map((v, k) => Math.log(v! / part[k]!));
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) * Math.sqrt(252) * 100;
    return -vol;   // 변동성이 낮을수록 탐욕 쪽
  });
  const parts = [
    { key: 'above20', label: '20일선 위 종목', series: above20, unit: '%' },
    { key: 'above60', label: '60일선 위 종목', series: above60, unit: '%' },
    { key: 'highLow', label: '60일 신고가 − 신저가', series: highLow, unit: '%p' },
    { key: 'advance', label: '10일 상승 − 하락 종목', series: adv, unit: '%p' },
    { key: 'trend', label: '지수와 125일 평균의 거리', series: trend, unit: '%' },
    { key: 'calm', label: '지수 20일 변동성', series: calm, unit: '%' },
  ];
  return days.map((day, i) => {
    const comps = parts.map((p) => ({ key: p.key, label: p.label, unit: p.unit, value: p.series[i], pct: percentile(p.series, i) }));
    const used = comps.filter((x) => x.pct != null);
    const ok = rows[i].measured >= minMeasured && used.length >= 3;
    return { day, score: ok ? Math.round(used.reduce((a, x) => a + x.pct!, 0) / used.length) : null, comps, measured: rows[i].measured };
  });
}

function describe(c: { key: string; value: number | null; pct: number | null; unit: string }): string {
  if (c.value == null) return '계산할 일봉이 아직 부족합니다.';
  // For volatility the score runs the other way: a high score means a calmer market than usual.
  const where = c.pct == null ? '' : c.key === 'calm'
    ? ' 지난 1년 중 변동성이 ' + (c.pct >= 80 ? '낮은 편' : c.pct <= 20 ? '높은 편' : '중간') + '입니다(잔잔할수록 점수가 높음).'
    : ' 지난 1년 중 ' + (c.pct >= 80 ? '높은 편' : c.pct <= 20 ? '낮은 편' : '중간') + '(' + c.pct + '번째 백분위)입니다.';
  const v = c.key === 'calm' ? -c.value : c.value;
  const n = r2(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  const head = { above20: '종목의 ' + n + '%가 20일 평균 위', above60: '종목의 ' + n + '%가 60일 평균 위', highLow: '60일 신고가 종목이 신저가 종목보다 ' + r2(Math.abs(v)).toLocaleString('ko-KR') + '%p ' + (v >= 0 ? '많음' : '적음'),
    advance: '최근 10일 상승 종목이 하락 종목보다 ' + r2(Math.abs(v)).toLocaleString('ko-KR') + '%p ' + (v >= 0 ? '많음' : '적음'), trend: '지수가 125일 평균보다 ' + r2(Math.abs(v)).toLocaleString('ko-KR') + '% ' + (v >= 0 ? '위' : '아래'), calm: '연율 변동성 ' + n + '%' }[c.key] ?? '';
  return head + '.' + where;
}

export async function marketTemperature(market: Market, c: Client = db) {
  const rows = (await c.query<Breadth>(
    `SELECT day::text,measured,up,down,base20,above20,base60,above60,highs,lows FROM market_breadth WHERE market=$1 ORDER BY day`, [market])).rows;
  const idx = mainIndex[market];
  const index = new Map((await c.query<{ day: string; close: number }>('SELECT day::text,close::float8 FROM index_daily WHERE symbol=$1', [idx])).rows.map((r) => [r.day, r.close]));
  const series = temperatureSeries(rows, index);
  const last = [...series].reverse().find((s) => s.score != null) ?? null;
  const components: Component[] = (last?.comps ?? []).map((x) => ({ key: x.key, label: x.label, unit: x.unit, pct: x.pct,
    value: x.value == null ? null : r2(x.key === 'calm' ? -x.value : x.value), text: describe(x) }));
  const history = series.filter((s) => s.score != null).slice(-120).map((s) => ({ day: s.day, score: s.score! }));
  const prior = (n: number) => history.at(-1 - n)?.score ?? null;
  return { market, day: last?.day ?? null, score: last?.score ?? null, label: last?.score == null ? null : labelOf(last.score),
    change: { d1: last && prior(1) != null ? last.score! - prior(1)! : null, d5: last && prior(5) != null ? last.score! - prior(5)! : null },
    components, history, measured: last?.measured ?? 0, index: idx,
    note: '저장된 일봉으로 계산한 시장 폭 다섯 가지와 지수 변동성을 각자 지난 1년(250거래일) 안의 위치로 바꿔 평균했습니다. 0에 가까우면 공포, 100에 가까우면 탐욕입니다. 앞날을 예측하지 않습니다.' };
}

const tempTool: AxTool<{ market: 'KR' | 'US' }> = {
  name: 'market_temperature',
  description: '시장 온도계: 0(극단적 공포)~100(극단적 탐욕) 점수와 구성 항목(20일·60일선 위 종목 비율, 60일 신고가−신저가, 10일 상승−하락, 지수 추세, 지수 변동성)의 값과 지난 1년 백분위, 최근 120거래일 추이. 장세를 물을 때 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, required: ['market'], additionalProperties: false },
  run: async (i) => {
    const t = await marketTemperature(i.market);
    return { ...t, history: t.history.filter((_, k, a) => k % 5 === (a.length - 1) % 5) };
  },
};
registerTools(tempTool);
