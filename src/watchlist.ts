// 관심종목·알림 (시그널·전략 5단계). 오너가 지켜볼 종목 목록과, 장 마감 뒤 저장된 일봉·시장 신호로 확인하는 알림.
// 알림은 AX 알림 피드(app_events 'watch.alert')로만 나가고 주문을 만들지 않는다. 관심종목은 일봉 수집·과거 일봉 채우기에서
// 먼저 처리되므로 목록에 넣으면 그 종목의 숫자가 가장 먼저 최신이 된다.
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { recordEvent } from './events.ts';
import { lastClosedSession } from './market-calendar.ts';
import { heldSymbols, signalKinds, type SignalKind } from './market-signals.ts';
import { AxActionError, registerActions, registerTools, type AxAction, type AxTool } from './ax-registry.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type AlertKind = 'price_above' | 'price_below' | 'change_up' | 'change_down' | 'signal';
export const alertKinds: Record<AlertKind, { label: string; unit: '' | '%' | null; once: boolean }> = {
  price_above: { label: '종가가 이 값 이상', unit: '', once: true },
  price_below: { label: '종가가 이 값 이하', unit: '', once: true },
  change_up: { label: '하루 상승률이 이 % 이상', unit: '%', once: false },
  change_down: { label: '하루 하락률이 이 % 이상', unit: '%', once: false },
  signal: { label: '시장 신호가 나오면', unit: null, once: false },
};
export const maxSymbols = 100;
export const maxAlertsPerSymbol = 10;
export class WatchError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const symbolPattern: Record<Market, RegExp> = { KR: /^[A-Z0-9]{6}$/, US: /^[A-Z0-9][A-Z0-9.-]{0,15}$/ };
function cleanSymbol(market: unknown, symbol: unknown): { market: Market; symbol: string } {
  if (market !== 'KR' && market !== 'US') throw new WatchError('시장은 KR 또는 US여야 합니다.');
  const s = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
  if (!symbolPattern[market].test(s)) throw new WatchError('종목 코드가 올바르지 않습니다.');
  return { market, symbol: s };
}
const num = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 100) / 100));
const pct = (v: number) => (v > 0 ? '+' : '') + v.toFixed(2) + '%';

/** One sentence for an alert, as the screens and the AX panel show it. */
export function alertText(kind: AlertKind, value: number | null) {
  if (kind === 'signal') return '시장 신호가 나오면';
  if (kind === 'change_up') return '하루 +' + value + '% 이상 오르면';
  if (kind === 'change_down') return '하루 -' + value + '% 이상 내리면';
  return '종가 ' + num(value!) + (kind === 'price_above' ? ' 이상' : ' 이하');
}

export type WatchItem = {
  market: Market; symbol: string; name: string; exchange: string | null; note: string; addedAt: string;
  day: string | null; close: number | null; change1: number | null; change20: number | null; stale: boolean; held: boolean;
  signals: { kind: SignalKind; label: string; side: 'buy' | 'sell'; day: string }[];
  alerts: { id: string; kind: AlertKind; value: number | null; active: boolean; lastFiredDay: string | null; text: string }[];
};

export async function listWatchlist(market: Market | null, now = new Date(), c: Client = db) {
  const { rows } = await c.query<{ market: Market; symbol: string; name: string | null; exchange: string | null; note: string; addedAt: Date;
    day: string | null; closes: number[] | null }>(
    `SELECT w.market,w.symbol,i.name,i.exchange,w.note,w.added_at AS "addedAt",p.day,p.closes
     FROM watchlist w LEFT JOIN instruments i ON i.market=w.market AND i.symbol=w.symbol
     LEFT JOIN LATERAL (SELECT max(day)::text AS day, array_agg(close::float8 ORDER BY day DESC) AS closes
       FROM (SELECT day,close FROM daily_prices d WHERE d.market=w.market AND d.symbol=w.symbol ORDER BY day DESC LIMIT 21) x) p ON true
     WHERE $1::text IS NULL OR w.market=$1 ORDER BY w.market, w.added_at`, [market]);
  const { rows: alerts } = await c.query<{ id: string; market: Market; symbol: string; kind: AlertKind; value: number | null; active: boolean; lastFiredDay: string | null }>(
    `SELECT id::text,market,symbol,kind,value::float8 AS value,active,last_fired_day::text AS "lastFiredDay" FROM watch_alerts
     WHERE $1::text IS NULL OR market=$1 ORDER BY id`, [market]);
  const { rows: sigs } = await c.query<{ market: Market; symbol: string; kind: SignalKind; side: 'buy' | 'sell'; day: string }>(
    `SELECT s.market,s.symbol,s.kind,s.side,s.day::text FROM market_signals s JOIN watchlist w ON w.market=s.market AND w.symbol=s.symbol
     WHERE ($1::text IS NULL OR s.market=$1) AND s.day >= (SELECT max(day) FROM market_signals m WHERE m.market=s.market) - 7
     ORDER BY s.day DESC, s.kind`, [market]);
  const held = { KR: await heldSymbols(c, 'KR'), US: await heldSymbols(c, 'US') };
  const lastDay = { KR: lastClosedSession('KR', now)?.date ?? null, US: lastClosedSession('US', now)?.date ?? null };
  const items: WatchItem[] = rows.map((r) => {
    const k = r.closes ?? [];
    const ch = (n: number) => (k.length > n && k[n] > 0 ? Math.round((k[0] / k[n] - 1) * 10_000) / 100 : null);
    const key = (x: { market: string; symbol: string }) => x.market === r.market && x.symbol === r.symbol;
    return {
      market: r.market, symbol: r.symbol, name: r.name ?? r.symbol, exchange: r.exchange, note: r.note, addedAt: r.addedAt.toISOString(),
      day: r.day, close: k[0] ?? null, change1: ch(1), change20: ch(20), held: held[r.market].has(r.symbol),
      stale: !r.day || (lastDay[r.market] != null && r.day < lastDay[r.market]!),
      signals: sigs.filter(key).slice(0, 4).map((s) => ({ kind: s.kind, label: signalKinds[s.kind]?.label ?? s.kind, side: s.side, day: s.day })),
      alerts: alerts.filter(key).map((a) => ({ id: a.id, kind: a.kind, value: a.value, active: a.active, lastFiredDay: a.lastFiredDay, text: alertText(a.kind, a.value) })),
    };
  });
  return { items, limit: maxSymbols, alertKinds: Object.fromEntries(Object.entries(alertKinds).map(([k, v]) => [k, v.label])),
    note: '알림은 장 마감 뒤 저장된 종가와 시장 신호로 확인해 알림 탭에 올립니다. 주문을 내지 않습니다. 목표가 알림은 한 번 울리면 꺼집니다.' };
}

export async function addWatch(c: Client, rawMarket: unknown, rawSymbol: unknown, note: unknown = '') {
  const { market, symbol } = cleanSymbol(rawMarket, rawSymbol);
  const text = typeof note === 'string' ? note.trim().slice(0, 200) : '';
  const { rows: [i] } = await c.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [market, symbol]);
  if (!i) throw new WatchError('종목을 찾을 수 없습니다: ' + symbol, 404);
  const { rows: [n] } = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM watchlist');
  const { rowCount } = await c.query(
    `INSERT INTO watchlist(market,symbol,note) SELECT $1,$2,$3 WHERE $4::int < $5
     ON CONFLICT(market,symbol) DO UPDATE SET note=CASE WHEN $3='' THEN watchlist.note ELSE excluded.note END`, [market, symbol, text, n.n, maxSymbols]);
  if (!rowCount) throw new WatchError('관심종목은 ' + maxSymbols + '개까지 담을 수 있습니다.', 409);
  return { market, symbol, name: i.name };
}

export async function removeWatch(c: Client, rawMarket: unknown, rawSymbol: unknown) {
  const { market, symbol } = cleanSymbol(rawMarket, rawSymbol);
  const { rowCount } = await c.query('DELETE FROM watchlist WHERE market=$1 AND symbol=$2', [market, symbol]);
  return { removed: rowCount === 1 };
}

export async function addAlert(c: Client, rawMarket: unknown, rawSymbol: unknown, kind: unknown, rawValue: unknown) {
  const { market, symbol } = cleanSymbol(rawMarket, rawSymbol);
  if (typeof kind !== 'string' || !Object.hasOwn(alertKinds, kind)) throw new WatchError('알림 종류가 올바르지 않습니다.');
  const k = kind as AlertKind;
  let value: number | null = null;
  if (k !== 'signal') {
    value = Number(rawValue);
    if (!Number.isFinite(value) || value <= 0) throw new WatchError('알림 기준값은 0보다 커야 합니다.');
    if ((k === 'change_up' || k === 'change_down') && value > 50) throw new WatchError('등락률 기준은 50% 이하로 정하세요.');
  }
  const { rows: [w] } = await c.query<{ n: number }>(
    'SELECT (SELECT count(*)::int FROM watch_alerts a WHERE a.market=w.market AND a.symbol=w.symbol) AS n FROM watchlist w WHERE market=$1 AND symbol=$2', [market, symbol]);
  if (!w) throw new WatchError('먼저 관심종목에 담으세요.', 404);
  if (w.n >= maxAlertsPerSymbol) throw new WatchError('종목마다 알림은 ' + maxAlertsPerSymbol + '개까지입니다.', 409);
  const { rows: [a] } = await c.query<{ id: string }>('INSERT INTO watch_alerts(market,symbol,kind,value) VALUES($1,$2,$3,$4) RETURNING id::text', [market, symbol, k, value]);
  return { id: a.id, text: alertText(k, value) };
}

export async function removeAlert(c: Client, id: unknown) {
  if (typeof id !== 'string' || !/^\d{1,18}$/.test(id)) throw new WatchError('알림 번호가 올바르지 않습니다.');
  const { rowCount } = await c.query('DELETE FROM watch_alerts WHERE id=$1', [id]);
  return { removed: rowCount === 1 };
}

/** The screen's single POST: {action:'add'|'remove'|'alert'|'unalert', ...}. */
export async function changeWatchlist(input: Record<string, unknown>) {
  return transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('watchlist'))");
    if (input.action === 'add') return addWatch(c, input.market, input.symbol, input.note);
    if (input.action === 'remove') return removeWatch(c, input.market, input.symbol);
    if (input.action === 'alert') return addAlert(c, input.market, input.symbol, input.kind, input.value);
    if (input.action === 'unalert') return removeAlert(c, input.id);
    throw new WatchError('action은 add, remove, alert, unalert 중 하나여야 합니다.');
  });
}

type Firing = { id: string; symbol: string; name: string; kind: AlertKind; value: number | null; text: string; detail: string };
/**
 * Checks active alerts against the last settled session once its bars are stored. An alert fires at most once per
 * session (last_fired_day); target-price alerts switch off after firing. A symbol whose bar for that session is not
 * stored yet is retried on the next pass, so a late scan still fires on the right day.
 */
export async function checkWatchAlerts(market: Market, now = new Date(), c: Client = db) {
  const day = lastClosedSession(market, now)?.date;
  if (!day) return { day: null, fired: [] as Firing[] };
  const { rows } = await c.query<{ id: string; symbol: string; name: string | null; kind: AlertKind; value: number | null; close: number | null; prev: number | null }>(
    `SELECT a.id::text,a.symbol,i.name,a.kind,a.value::float8 AS value,d.close::float8 AS close,
       (SELECT p.close::float8 FROM daily_prices p WHERE p.market=a.market AND p.symbol=a.symbol AND p.day<$2::date ORDER BY p.day DESC LIMIT 1) AS prev
     FROM watch_alerts a LEFT JOIN instruments i ON i.market=a.market AND i.symbol=a.symbol
     LEFT JOIN daily_prices d ON d.market=a.market AND d.symbol=a.symbol AND d.day=$2::date
     WHERE a.market=$1 AND a.active AND (a.last_fired_day IS NULL OR a.last_fired_day<$2::date)`, [market, day]);
  const fired: Firing[] = [];
  for (const r of rows) {
    if (r.close == null) continue;
    const change = r.prev ? (r.close / r.prev - 1) * 100 : null;
    let detail: string | null = null;
    if (r.kind === 'price_above' && r.close >= r.value!) detail = '종가 ' + num(r.close) + ' (기준 ' + num(r.value!) + ' 이상)';
    if (r.kind === 'price_below' && r.close <= r.value!) detail = '종가 ' + num(r.close) + ' (기준 ' + num(r.value!) + ' 이하)';
    if (r.kind === 'change_up' && change != null && change >= r.value!) detail = '하루 ' + pct(change) + ' (기준 +' + r.value + '%)';
    if (r.kind === 'change_down' && change != null && change <= -r.value!) detail = '하루 ' + pct(change) + ' (기준 -' + r.value + '%)';
    if (r.kind === 'signal') {
      const { rows: s } = await c.query<{ kind: SignalKind }>('SELECT kind FROM market_signals WHERE market=$1 AND symbol=$2 AND day=$3::date ORDER BY kind', [market, r.symbol, day]);
      if (s.length) detail = s.map((x) => signalKinds[x.kind]?.label ?? x.kind).join(', ');
    }
    if (!detail) continue;
    const once = alertKinds[r.kind].once;
    const { rowCount } = await c.query(
      `UPDATE watch_alerts SET last_fired_day=$2::date, active=active AND NOT $3 WHERE id=$1 AND (last_fired_day IS NULL OR last_fired_day<$2::date)`, [r.id, day, once]);
    if (!rowCount) continue;
    const name = r.name ?? r.symbol;
    fired.push({ id: r.id, symbol: r.symbol, name, kind: r.kind, value: r.value, text: alertText(r.kind, r.value), detail });
    await recordEvent({ kind: 'watch.alert', severity: 'notice', market, subject: 'stock:' + market + ':' + r.symbol,
      title: '관심종목 ' + name + ': ' + (r.kind === 'signal' ? '시장 신호 ' + detail : detail),
      body: day + ' 마감 기준. 알림 조건: ' + alertText(r.kind, r.value) + (once ? '. 목표가 알림이라 이번에 꺼졌습니다.' : '.'),
      data: { symbol: r.symbol, alertId: r.id, kind: r.kind, day }, dedupe: 'watch:' + r.id + ':' + day }, c);
  }
  return { day, fired };
}

const watchTool: AxTool<{ market?: 'KR' | 'US' }> = {
  name: 'watchlist_status',
  description: '오너의 관심종목 목록: 종목마다 최근 종가, 1일·20일 등락률, 최근 시장 신호, 보유 여부, 걸어 둔 알림(조건, 켜짐, 마지막으로 울린 날). "내 관심종목 어때?"에 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, additionalProperties: false },
  ownerOnly: true,
  run: async (i, ctx) => listWatchlist(i.market ?? null, ctx.now()),
};
registerTools(watchTool);

const watchAction: AxAction<{ change: 'add' | 'remove' | 'alert'; market: 'KR' | 'US'; symbol: string; kind?: AlertKind; value?: number; note?: string }> = {
  name: 'watchlist_change',
  description: '관심종목에 종목을 담거나(add) 빼거나(remove), 담긴 종목에 알림을 겁니다(alert: kind price_above·price_below는 종가 기준값, change_up·change_down은 하루 등락률 %, signal은 값 없음). 주문과 무관합니다.',
  input: { type: 'object', properties: {
    change: { type: 'string', enum: ['add', 'remove', 'alert'] }, market: { type: 'string', enum: ['KR', 'US'] },
    symbol: { type: 'string', pattern: '^[A-Za-z0-9.\\-]{1,16}$' }, kind: { type: 'string', enum: Object.keys(alertKinds) },
    value: { type: 'number', minimum: 0 }, note: { type: 'string', maxLength: 200 } },
    required: ['change', 'market', 'symbol'], additionalProperties: false },
  moneyMoving: false,
  draft: async (i) => {
    const symbol = i.symbol.toUpperCase();
    const { rows: [s] } = await db.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [i.market, symbol]);
    if (!s) return '종목을 찾을 수 없습니다: ' + symbol;
    if (i.change === 'alert') {
      if (!i.kind) return '알림 종류(kind)가 필요합니다.';
      if (i.kind !== 'signal' && !(Number(i.value) > 0)) return '알림 기준값(value)이 필요합니다.';
      return { title: s.name + ' 알림 추가', confirmLabel: '알림 걸기', description: alertText(i.kind, i.kind === 'signal' ? null : Number(i.value)) +
        ' 알림을 겁니다. 장 마감 뒤 저장된 종가로 확인해 알림 탭에 올리고, 주문은 내지 않습니다. 관심종목에 없으면 함께 담습니다.' };
    }
    return i.change === 'add'
      ? { title: s.name + ' 관심종목 추가', confirmLabel: '담기', description: '관심종목에 담습니다. 이 종목의 일봉을 먼저 수집합니다. 주문은 내지 않습니다.' }
      : { title: s.name + ' 관심종목 빼기', confirmLabel: '빼기', description: '관심종목에서 빼고, 이 종목에 걸린 알림도 함께 지웁니다.' };
  },
  execute: async (i) => {
    try {
      if (i.change === 'remove') { await changeWatchlist({ action: 'remove', market: i.market, symbol: i.symbol }); return '관심종목에서 뺐습니다.'; }
      const added = await changeWatchlist({ action: 'add', market: i.market, symbol: i.symbol, note: i.note ?? '' }) as { name: string };
      if (i.change === 'add') return added.name + '을(를) 관심종목에 담았습니다.';
      const a = await changeWatchlist({ action: 'alert', market: i.market, symbol: i.symbol, kind: i.kind, value: i.value }) as { text: string };
      return added.name + ' 알림을 걸었습니다: ' + a.text + '.';
    } catch (e) { if (e instanceof WatchError) throw new AxActionError(e.message); throw e; }
  },
};
registerActions(watchAction);
