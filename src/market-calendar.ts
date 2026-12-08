import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Market = 'KR' | 'US';
type Phase = 'pre' | 'open' | 'post' | 'closed' | 'unknown';
type Hours = [string, string];
interface Schedule {
  from: string;
  through: string;
  regular: Hours;
  closed: string[];
  special: Record<string, Hours>;
  unknown: string[];
  sources: string[];
}
interface Calendar {
  schemaVersion: number;
  reviewedOn: string;
  KR: Schedule;
  US: Schedule;
}
export interface Session {
  date: string;
  phase: Phase;
  open: string | null;
  close: string | null;
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T12:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().startsWith(value);
}

function validHours(value: unknown): value is Hours {
  return Array.isArray(value) && value.length === 2 &&
    value.every(time => typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) && value[0] < value[1];
}

export function readMarketCalendar(raw: string): Calendar {
  const value = JSON.parse(raw) as Calendar;
  if (value.schemaVersion !== 1 || !validDate(value.reviewedOn)) throw Error('Invalid calendar version or review date');
  for (const market of ['KR', 'US'] as const) {
    const schedule = value[market];
    if (!schedule || !validDate(schedule.from) || !validDate(schedule.through) || schedule.from > schedule.through ||
        !validHours(schedule.regular) || !Array.isArray(schedule.closed) || !Array.isArray(schedule.unknown) ||
        !schedule.special || typeof schedule.special !== 'object' || Array.isArray(schedule.special) ||
        !Array.isArray(schedule.sources) || !schedule.sources.length || !schedule.sources.every(url => typeof url === 'string' && url.startsWith('https://'))) {
      throw Error('Invalid schedule for ' + market);
    }
    const exceptions = [...schedule.closed, ...schedule.unknown, ...Object.keys(schedule.special)];
    if (new Set(exceptions).size !== exceptions.length ||
        !exceptions.every(date => validDate(date) && date >= schedule.from && date <= schedule.through) ||
        !Object.values(schedule.special).every(validHours)) throw Error('Invalid session exception for ' + market);
  }
  return value;
}

const packaged = readMarketCalendar(readFileSync(new URL('./sessions.json', import.meta.url), 'utf8'));
const zone = {KR: 'Asia/Seoul', US: 'America/New_York'};
const formatter = (timeZone: string) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', timeZoneName: 'longOffset',
});
const formatters = {KR: formatter(zone.KR), US: formatter(zone.US)};
let nextCheck = 0;
let cachedStamp = '';
let calendar: Calendar | null = packaged;

// The host can install a reviewed replacement atomically. A broken override suspends
// orders until repaired. File checks use the wall clock, distinct from backtest time.
function currentCalendar(): Calendar | null {
  if (!process.env.DATA_DIR) return packaged;
  const wallTime = Date.now();
  if (wallTime < nextCheck) return calendar;
  nextCheck = wallTime + 5_000;
  const path = join(process.env.DATA_DIR, 'market-sessions.json');
  try {
    const metadata = statSync(path, {throwIfNoEntry: false});
    if (!metadata) {
      cachedStamp = '';
      return calendar = packaged;
    }
    const stamp = path + ':' + metadata.mtimeMs + ':' + metadata.ino + ':' + metadata.size;
    if (stamp !== cachedStamp) {
      if (!metadata.isFile() || metadata.size > 256 * 1024) throw Error('Invalid calendar file');
      calendar = readMarketCalendar(readFileSync(path, 'utf8'));
      cachedStamp = stamp;
    }
    return calendar;
  } catch {
    cachedStamp = '';
    return calendar = null;
  }
}

export function isPlanningWindow(session: Session, now: Date, paperRecovery: boolean) {
  if (!session.open) return false;
  const elapsed = +now - Date.parse(session.open);
  const window = 30 * 60_000;
  return session.phase === 'pre' && elapsed >= -window ||
    paperRecovery && session.phase === 'open' && elapsed >= 0 && elapsed < window;
}

export function marketClock(market: Market, now: Date): Session {
  if (!Number.isFinite(now.getTime())) throw RangeError('Invalid market time');
  const parts = Object.fromEntries(formatters[market].formatToParts(now).map(part => [part.type, part.value]));
  const date = [parts.year, parts.month, parts.day].join('-');
  const result: Session = {date, phase: 'unknown', open: null, close: null};
  const schedule = currentCalendar()?.[market];
  if (!schedule || date < schedule.from || date > schedule.through || schedule.unknown.includes(date)) return result;
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun' || schedule.closed.includes(date)) return {...result, phase: 'closed'};
  const [start, end] = schedule.special[date] ?? schedule.regular;
  // DST changes in these markets do not occur during an equity session.
  const offset = parts.timeZoneName.replace('GMT', '') || 'Z';
  const open = new Date(date + 'T' + start + ':00' + offset);
  const close = new Date(date + 'T' + end + ':00' + offset);
  let phase: Phase = 'closed';
  if (now >= close) phase = 'post';
  else if (now >= open) phase = 'open';
  else if (now.getTime() >= open.getTime() - 4 * 3600_000) phase = 'pre';
  return {date, phase, open: open.toISOString(), close: close.toISOString()};
}

/** The most recent session of a market that has closed by `now`. */
export function lastClosedSession(market: Market, now: Date) {
  for (let i = 0; i <= 12; i++) {
    const s = marketClock(market, new Date(+now - i * 86_400_000));
    if (s.phase === 'unknown') return null;
    if (s.close && +now >= Date.parse(s.close)) return {date: s.date, close: s.close};
  }
  return null;
}
