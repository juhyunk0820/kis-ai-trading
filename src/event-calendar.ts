// 이벤트 캘린더 (시그널·전략 5단계). 앞으로(그리고 지난 한 주) 시장과 앱에서 일어날 일을 날짜별로 모은다.
// 시장: 휴장·단축 거래·일정 미확인(주문 멈춤)은 검토된 거래 일정표(sessions.json)에서, 옵션 만기일은 규칙으로 계산한다.
// 앱(오너만): 정기 보고서 일정, 추천 전략 주간 검증, 주간 리뷰, 보유·관심종목 공시. 외부 경제 일정은 출처가 없어 넣지 않는다.
import type { PoolClient } from 'pg';
import { db } from './db.ts';
import { marketClock } from './market-calendar.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type EventKind = 'holiday' | 'short' | 'unknown' | 'expiry' | 'review' | 'recommend' | 'report' | 'disclosure';
export const eventNames: Record<EventKind, string> = {
  holiday: '휴장', short: '시간 변경', unknown: '일정 미확인', expiry: '만기일', review: '주간 리뷰', recommend: '추천 검증', report: '정기 보고서', disclosure: '공시',
};
export type CalendarItem = { date: string; market: Market | null; kind: EventKind; title: string; detail: string; time: string | null; symbol?: string };
const maxDays = 92;
const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => day(new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000));
const weekday = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
const marketName: Record<Market, string> = { KR: '국내', US: '미국' };
// Noon UTC is the same calendar date in Seoul (21:00) and New York (07:00).
const session = (market: Market, date: string) => marketClock(market, new Date(date + 'T12:00:00Z'));
const isTrading = (market: Market, date: string) => session(market, date).phase !== 'closed' && session(market, date).phase !== 'unknown';

export function dates(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Weekday market closures, changed hours and days the reviewed schedule does not cover. */
export function marketDays(market: Market, from: string, to: string): CalendarItem[] {
  const out: CalendarItem[] = [];
  const regular = session(market, '2026-12-08'); // a regular Tuesday, for comparing hours
  const hm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('ko-KR', { timeZone: market === 'KR' ? 'Asia/Seoul' : 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }) : null);
  for (const date of dates(from, to)) {
    const w = weekday(date);
    if (w === 0 || w === 6) continue;
    const s = session(market, date);
    if (s.phase === 'unknown') { out.push({ date, market, kind: 'unknown', title: marketName[market] + ' 거래 일정 미확인', detail: '검토된 거래 일정표에 없는 날이라 자동 주문을 보내지 않습니다.', time: null }); continue; }
    if (s.phase === 'closed') { out.push({ date, market, kind: 'holiday', title: marketName[market] + ' 휴장', detail: '장이 열리지 않습니다. 시그널·추천 검증은 직전 거래일 마감 기준으로 남습니다.', time: null }); continue; }
    const open = hm(s.open), close = hm(s.close);
    if (regular.open && (open !== hm(regular.open) || close !== hm(regular.close)))
      out.push({ date, market, kind: 'short', title: marketName[market] + ' 거래 시간 변경 ' + open + '~' + close, detail: '평소와 다른 시간에 열리거나 닫힙니다(현지 시각).', time: null });
  }
  return out;
}

/** KR: second Thursday of each month; US: third Friday. A closed day moves to the trading day before. Quarter months are joint expiries. */
export function expiries(market: Market, from: string, to: string): CalendarItem[] {
  const out: CalendarItem[] = [];
  const target = market === 'KR' ? { w: 4, nth: 2 } : { w: 5, nth: 3 };
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(m + '-28', 4).slice(0, 7)) {
    let count = 0, date = '';
    for (let d = 1; d <= 31 && !date; d++) {
      const x = m + '-' + String(d).padStart(2, '0');
      if (!x.startsWith(m) || Number.isNaN(Date.parse(x))) break;
      if (weekday(x) === target.w && ++count === target.nth) date = x;
    }
    if (!date) continue;
    for (let i = 0; i < 7 && !isTrading(market, date) && session(market, date).phase !== 'unknown'; i++) date = addDays(date, -1);
    if (date < from || date > to) continue;
    const quarter = ['03', '06', '09', '12'].includes(m.slice(5));
    out.push({ date, market, kind: 'expiry', time: null,
      title: marketName[market] + (quarter ? ' 선물·옵션 동시 만기일' : ' 옵션 만기일'),
      detail: (market === 'KR' ? '코스피200 파생상품 만기(매월 둘째 목요일).' : '미국 주식·지수 옵션 월물 만기(매월 셋째 금요일).') + ' 장 막판 거래량과 변동이 커질 수 있습니다.' });
  }
  return out;
}

/** The last trading day of each ISO week, when weekly reviews of rule strategies run (2 hours after that close). */
export function reviewDays(market: Market, from: string, to: string) {
  const out: string[] = [];
  for (const date of dates(from, to)) {
    if (!isTrading(market, date)) continue;
    let last = true;
    for (let x = addDays(date, 1); weekday(x) !== 1; x = addDays(x, 1)) if (isTrading(market, x)) { last = false; break; }
    if (last) out.push(date);
  }
  return out;
}

async function ownerItems(from: string, to: string, now: Date, c: Client): Promise<CalendarItem[]> {
  const out: CalendarItem[] = [];
  // 정기 보고서: owner schedules in KST; empty weekdays = Monday to Friday.
  const { rows: plans } = await c.query<{ time: string; weekdays: number[]; title: string }>('SELECT time,weekdays,title FROM report_schedules ORDER BY time');
  for (const date of dates(from, to)) {
    const iso = ((weekday(date) + 6) % 7) + 1;
    for (const p of plans) if (p.weekdays.length ? p.weekdays.includes(iso) : iso <= 5)
      out.push({ date, market: null, kind: 'report', title: p.title, detail: '대화로 만든 정기 보고서 일정입니다. 보고서 화면과 AX 알림에 올라옵니다.', time: p.time });
  }
  for (const market of ['KR', 'US'] as const) {
    const { rows: [n] } = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM strategies WHERE market=$1 AND status='signal'", [market]);
    if (n.n) for (const date of reviewDays(market, from, to))
      out.push({ date, market, kind: 'review', title: marketName[market] + ' 주간 리뷰', time: null,
        detail: '시그널이 켜진 전략 ' + n.n + '개를 그 주 마감 2시간 뒤 다시 검토해 수정안을 만듭니다. 수정안은 오너가 승인해야 적용됩니다.' });
    const { rows: [r] } = await c.query<{ at: Date | null }>('SELECT max(created_at) AS at FROM recommend_runs WHERE market=$1', [market]);
    const due = r.at ? day(new Date(+r.at + 6 * 86_400_000)) : day(now);
    const next = due < day(now) ? day(now) : due;
    if (next >= from && next <= to)
      out.push({ date: next, market, kind: 'recommend', title: marketName[market] + ' 추천 전략 주간 검증', time: null,
        detail: '장이 닫혀 있는 동안 신호·청산 조합 40개를 바구니로 다시 시험해 추천을 올리거나 내립니다. 지난 검증 뒤 6일이 지나면 돕니다.' });
  }
  // 공시: filings of held or watched KR symbols in the range (past part of the calendar).
  const { rows: v } = await c.query<{ holdings: { market: string; symbol: string }[] }>('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1');
  const held = (v[0]?.holdings ?? []).filter((h) => h.market === 'KR').map((h) => h.symbol);
  const { rows: filings } = await c.query<{ date: string; symbol: string; corp: string; report: string; category: string | null; severity: string | null }>(
    `SELECT received_date::text AS date,symbol,corp_name AS corp,report_name AS report,category,severity FROM disclosures
     WHERE market='KR' AND received_date BETWEEN $1::date AND $2::date AND (symbol=ANY($3::text[]) OR symbol IN (SELECT symbol FROM watchlist WHERE market='KR'))
     ORDER BY received_date, receipt_no LIMIT 200`, [from, to, held]);
  for (const f of filings)
    out.push({ date: f.date, market: 'KR', kind: 'disclosure', symbol: f.symbol, time: null, title: f.corp + ' · ' + f.report.trim(),
      detail: (f.severity === 'block' ? '위험 공시: 자동 매수 제외 대상입니다. ' : f.severity === 'caution' ? '주의 공시입니다. ' : '') + (held.includes(f.symbol) ? '보유 종목' : '관심종목') + ' 공시.' });
  return out;
}

export function range(fromRaw: string | null, toRaw: string | null, now: Date) {
  const today = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const valid = (x: string | null) => (x && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x)) ? x : null);
  const from = valid(fromRaw) ?? addDays(today, -7);
  let to = valid(toRaw) ?? addDays(today, 35);
  if (to < from) to = from;
  if (to > addDays(from, maxDays)) to = addDays(from, maxDays);
  return { from, to, today };
}

export async function eventCalendar(opts: { from?: string | null; to?: string | null; owner: boolean }, now = new Date(), c: Client = db) {
  const { from, to, today } = range(opts.from ?? null, opts.to ?? null, now);
  const items: CalendarItem[] = [];
  for (const market of ['KR', 'US'] as const) items.push(...marketDays(market, from, to), ...expiries(market, from, to));
  if (opts.owner) items.push(...await ownerItems(from, to, now, c));
  const order: EventKind[] = ['unknown', 'holiday', 'short', 'expiry', 'disclosure', 'review', 'recommend', 'report'];
  items.sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.kind) - order.indexOf(b.kind) || (a.time ?? '').localeCompare(b.time ?? ''));
  return { from, to, today, items, kinds: eventNames,
    note: '휴장·거래 시간은 검토된 거래 일정표, 만기일은 규칙(국내 둘째 목요일·미국 셋째 금요일, 휴장이면 직전 거래일)으로 계산했습니다.' +
      (opts.owner ? ' 보고서·검증·리뷰 일정과 보유·관심종목 공시도 함께 보여 줍니다.' : '') + ' 경제 지표 발표 같은 외부 일정은 아직 넣지 않았습니다.' };
}

const calendarTool: AxTool<{ from?: string; to?: string }> = {
  name: 'calendar_events',
  description: '이벤트 캘린더: 기간(기본 지난 7일~앞으로 35일, 최대 92일) 안의 국내·미국 휴장, 단축 거래, 옵션 만기일, 그리고 오너에게는 정기 보고서, 추천 전략 주간 검증, 주간 리뷰, 보유·관심종목 공시. "다음 주 휴장 있어?", "이번 달 만기일 언제야?"에 씁니다.',
  input: { type: 'object', properties: { from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } }, additionalProperties: false },
  run: async (i, ctx) => eventCalendar({ from: i.from ?? null, to: i.to ?? null, owner: ctx.owner }, ctx.now()),
};
registerTools(calendarTool);
