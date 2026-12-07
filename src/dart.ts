// DART (금융감독원 전자공시) risk disclosures for domestic listed companies.
// The owner registers the OpenDART key with ops/Register-Credentials.ps1 -Provider DART; it never leaves the server.
import type { PoolClient } from 'pg';
import { db } from './db.ts';

export type RiskSeverity = 'block' | 'caution';
export type RiskCategory =
  | 'delisting' | 'embezzlement' | 'insolvency' | 'halt'
  | 'dilution' | 'capital_reduction' | 'inquiry' | 'pledge' | 'market_warning';
export const riskLabels: Record<RiskCategory, string> = {
  delisting: '상장폐지·관리종목·감사의견',
  embezzlement: '횡령·배임',
  insolvency: '회생·부도·영업정지',
  halt: '매매거래정지',
  dilution: 'CB·BW·EB·유상증자',
  capital_reduction: '감자',
  inquiry: '조회공시',
  pledge: '주식담보',
  market_warning: '투자경고·위험 지정',
};
/** Days during which a disclosure keeps new automatic buys away from the company. */
export const riskWindowDays: Record<RiskSeverity, number> = { block: 90, caution: 30 };

const rules: Array<[RiskCategory, RiskSeverity, RegExp]> = [
  ['delisting', 'block', /상장폐지|상장적격성|관리종목|감사의견(?:거절|부적정|한정)|의견거절|감사보고서제출(?:지연|불이행)|불성실공시법인/],
  ['embezzlement', 'block', /횡령|배임/],
  ['insolvency', 'block', /회생절차|부도발생|영업정지|해산사유|파산|은행거래정지/],
  ['halt', 'block', /매매거래정지|거래정지/],
  ['market_warning', 'block', /투자경고종목|투자위험종목/],
  ['dilution', 'caution', /전환사채권발행결정|신주인수권부사채권발행결정|교환사채권발행결정|유상증자결정/],
  ['capital_reduction', 'caution', /감자결정|자본감소/],
  ['inquiry', 'caution', /조회공시|풍문또는보도|현저한시황변동/],
  ['pledge', 'caution', /주식담보|담보제공/],
];
/** Classifies a DART report name. Releases (해제) and withdrawals (철회) are not risk events. */
export function classifyDisclosure(reportName: string): { category: RiskCategory; severity: RiskSeverity } | null {
  const name = reportName.replace(/\s+/g, '').replace(/^\[[^\]]*\]/g, '');
  if (/해제|철회/.test(name)) return null;
  for (const [category, severity, pattern] of rules) if (pattern.test(name)) return { category, severity };
  return null;
}

export type Disclosure = {
  receiptNo: string; corpName: string; symbol: string; exchange: 'KOSPI' | 'KOSDAQ';
  reportName: string; filer: string; receivedDate: string; remark: string;
};
type DartRow = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export function parseDartList(body: unknown): { rows: Disclosure[]; totalPages: number } {
  const b = body as { status?: string; message?: string; total_page?: number; list?: DartRow[] };
  if (b?.status === '013') return { rows: [], totalPages: 0 };
  if (b?.status !== '000' || !Array.isArray(b.list)) throw new DartError(String(b?.status ?? 'format'));
  const rows: Disclosure[] = [];
  for (const r of b.list) {
    const symbol = text(r.stock_code), cls = text(r.corp_cls), receiptNo = text(r.rcept_no), day = text(r.rcept_dt);
    // Only KOSPI (Y) and KOSDAQ (K) common stock codes reach the trading universe.
    if (!/^[0-9A-Z]{6}$/.test(symbol) || !['Y', 'K'].includes(cls) || !/^\d{14}$/.test(receiptNo) || !/^\d{8}$/.test(day)) continue;
    rows.push({
      receiptNo, symbol, exchange: cls === 'Y' ? 'KOSPI' : 'KOSDAQ',
      corpName: text(r.corp_name).slice(0, 200), reportName: text(r.report_nm).slice(0, 300),
      filer: text(r.flr_nm).slice(0, 200), receivedDate: day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6),
      remark: text(r.rm).slice(0, 20),
    });
  }
  return { rows, totalPages: Number.isSafeInteger(b.total_page) ? b.total_page! : 1 };
}
export class DartError extends Error {
  status: string;
  constructor(status: string) {
    // 010·011·012: key or IP not accepted. 020: daily request limit. 800: maintenance.
    super('DART 응답 상태 ' + status);
    this.status = status;
  }
}

/** Every listed-company disclosure received on one day (YYYYMMDD), all pages. */
export async function fetchDisclosures(apiKey: string, day: string, fetcher: typeof fetch = fetch): Promise<Disclosure[]> {
  if (!/^\d{8}$/.test(day)) throw Error('DART 조회일 형식');
  const rows: Disclosure[] = [];
  // Y: 유가증권시장, K: 코스닥. Asking per market skips the unlisted filers' pages.
  for (const corpClass of ['Y', 'K'])
    for (let page = 1, total = 1; page <= total && page <= 60; page++) {
      const url = new URL('https://opendart.fss.or.kr/api/list.json');
      url.search = new URLSearchParams({
        crtfc_key: apiKey, bgn_de: day, end_de: day, corp_cls: corpClass, page_no: String(page), page_count: '100',
      }).toString();
      const r = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new DartError('HTTP ' + r.status);
      const parsed = parseDartList(await r.json());
      rows.push(...parsed.rows);
      total = parsed.totalPages;
    }
  return rows;
}

export async function saveDisclosures(day: string, rows: Disclosure[], client: Pick<PoolClient, 'query'> = db) {
  const data = rows.map((r) => ({ ...r, ...(classifyDisclosure(r.reportName) ?? { category: null, severity: null }) }));
  await client.query(
    `INSERT INTO disclosures(receipt_no,market,symbol,corp_name,report_name,filer,received_date,remark,category,severity)
     SELECT DISTINCT ON ("receiptNo") "receiptNo",'KR',symbol,"corpName","reportName",filer,"receivedDate"::date,remark,category,severity
     FROM jsonb_to_recordset($1) AS t("receiptNo" text,symbol text,"corpName" text,"reportName" text,filer text,
       "receivedDate" text,remark text,category text,severity text)
     ORDER BY "receiptNo" ON CONFLICT(receipt_no) DO UPDATE SET report_name=excluded.report_name,remark=excluded.remark,
       category=excluded.category,severity=excluded.severity`,
    [JSON.stringify(data)],
  );
  await client.query(
    `INSERT INTO disclosure_days(day,fetched_at,rows) VALUES($1::date,now(),$2)
     ON CONFLICT(day) DO UPDATE SET fetched_at=now(),rows=excluded.rows`,
    [day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6), rows.length],
  );
}

const kst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const compact = (d: Date) => kst.format(d).replaceAll('-', '');
/**
 * One collection step: today and yesterday on every call (new filings arrive all day),
 * plus the three oldest incomplete days of the risk window so a new install fills 90 days gradually.
 * A day is complete once it was fetched after 06:00 KST on the following day.
 */
export async function collectDisclosures(apiKey: string, now = new Date(), fetcher: typeof fetch = fetch) {
  const days = [compact(now), compact(new Date(now.valueOf() - 86400_000))];
  const { rows } = await db.query<{ day: string }>(
    `SELECT to_char(d,'YYYYMMDD') AS day FROM generate_series(($1::date-$2::int),($1::date-2),interval '1 day') d
     WHERE NOT EXISTS (SELECT 1 FROM disclosure_days x WHERE x.day=d::date
       AND x.fetched_at>(d::date+interval '1 day 6 hours') AT TIME ZONE 'Asia/Seoul')
     ORDER BY d LIMIT 3`,
    [kst.format(now), riskWindowDays.block],
  );
  days.push(...rows.map((r) => r.day));
  for (const day of days) await saveDisclosures(day, await fetchDisclosures(apiKey, day, fetcher));
}

export type RiskFlag = { source: 'dart' | 'krx'; category: RiskCategory | 'administrative' | 'trading_halted'; label: string; date: string | null; title: string };
/**
 * Domestic symbols whose new automatic buys are held: recent DART risk filings within their window,
 * and the KIS master's 관리종목·거래정지·투자경고/위험 flags. Selling stays allowed.
 */
export async function riskFlags(client: Pick<PoolClient, 'query'>, symbols: string[] | null, day: string) {
  const flags = new Map<string, RiskFlag[]>();
  if (symbols?.length === 0) return flags;
  const add = (symbol: string, flag: RiskFlag) => flags.set(symbol, [...(flags.get(symbol) ?? []), flag]);
  const filings = await client.query<{ symbol: string; category: RiskCategory; received: string; title: string }>(
    `SELECT symbol,category,received_date::text AS received,report_name AS title FROM disclosures
     WHERE market='KR' AND ($1::text[] IS NULL OR symbol=ANY($1::text[])) AND category IS NOT NULL AND received_date<=$2::date
       AND received_date > $2::date - CASE severity WHEN 'block' THEN $3::int ELSE $4::int END
     ORDER BY symbol,received_date DESC,receipt_no DESC`,
    [symbols, day, riskWindowDays.block, riskWindowDays.caution],
  );
  for (const f of filings.rows)
    add(f.symbol, { source: 'dart', category: f.category, label: riskLabels[f.category], date: f.received, title: f.title });
  const meta = await client.query<{ symbol: string; halted: boolean | null; admin: boolean | null; warning: string | null }>(
    `SELECT symbol,trading_halted AS halted,administrative AS admin,market_warning AS warning FROM instrument_meta
     WHERE market='KR' AND ($1::text[] IS NULL OR symbol=ANY($1::text[]))
       AND (administrative OR trading_halted OR market_warning IN ('02','03'))`,
    [symbols],
  );
  for (const m of meta.rows) {
    if (m.admin) add(m.symbol, { source: 'krx', category: 'administrative', label: '관리종목', date: null, title: 'KIS 종목 마스터' });
    if (m.halted) add(m.symbol, { source: 'krx', category: 'trading_halted', label: '거래정지', date: null, title: 'KIS 종목 마스터' });
    // 01 투자주의 is common and short-lived; 02 투자경고 and 03 투자위험 hold buys.
    if (m.warning === '02' || m.warning === '03')
      add(m.symbol, { source: 'krx', category: 'market_warning', label: m.warning === '02' ? '투자경고' : '투자위험', date: null, title: 'KIS 종목 마스터' });
  }
  return flags;
}
