// 재무 체력: annual statements from OpenDART (KR) and SEC companyfacts (US), scored on ten checks.
// Scores are reference only: no sector comparison, and every number carries its period and source.
import type { PoolClient } from 'pg';
import { inflateRawSync } from 'node:zlib';

type Client = Pick<PoolClient, 'query'>;
type Fetcher = typeof fetch;
export type Year = {
  year: number; revenue: number | null; operatingIncome: number | null; netIncome: number | null; assets: number | null; liabilities: number | null;
  equity: number | null; currentAssets: number | null; currentLiabilities: number | null; capital: number | null; operatingCashFlow: number | null;
};
export type Statements = { market: 'KR' | 'US'; unit: 'KRW' | 'USD'; source: string; basis: string; years: Year[]; cik?: string };
export type Check = { group: '수익성' | '성장' | '건전성'; label: string; state: 'pass' | 'warn' | 'fail' | 'na'; value: string; rule: string };

const empty = (year: number): Year => ({ year, revenue: null, operatingIncome: null, netIncome: null, assets: null, liabilities: null, equity: null,
  currentAssets: null, currentLiabilities: null, capital: null, operatingCashFlow: null });

/** Reads the single entry of a ZIP archive (OpenDART corpCode.xml) through its central directory. */
export function unzipSingle(buf: Buffer): Buffer {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw Error('ZIP 끝 레코드 없음');
  const dir = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(dir) !== 0x02014b50) throw Error('ZIP 목록 손상');
  const method = buf.readUInt16LE(dir + 10), size = buf.readUInt32LE(dir + 20), local = buf.readUInt32LE(dir + 42);
  if (buf.readUInt32LE(local) !== 0x04034b50) throw Error('ZIP 파일 머리 손상');
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data, { maxOutputLength: 200_000_000 });
  throw Error('지원하지 않는 ZIP 압축 방식');
}
/** stock_code → corp_code pairs from CORPCODE.xml; unlisted companies (blank stock code) are dropped. */
export function parseCorpCodes(xml: string) {
  const out: { corpCode: string; stockCode: string; name: string }[] = [];
  for (const m of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    const get = (t: string) => new RegExp('<' + t + '>([^<]*)</' + t + '>').exec(m[1])?.[1].trim() ?? '';
    const stockCode = get('stock_code');
    if (/^[0-9A-Z]{6}$/.test(stockCode)) out.push({ corpCode: get('corp_code'), stockCode, name: get('corp_name') });
  }
  return out;
}
async function corpCode(c: Client, key: string, symbol: string, fetcher: Fetcher) {
  const fresh = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM dart_corps WHERE updated_at > now() - interval '30 days'`)).rows[0].n;
  if (!fresh) {
    const res = await fetcher('https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=' + key, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw Error('OpenDART 회사 코드 응답 ' + res.status);
    const rows = parseCorpCodes(unzipSingle(Buffer.from(await res.arrayBuffer())).toString('utf8'));
    if (!rows.length) throw Error('OpenDART 회사 코드 없음');
    await c.query(`INSERT INTO dart_corps(stock_code,corp_code,name,updated_at) SELECT *,now() FROM unnest($1::text[],$2::text[],$3::text[])
      ON CONFLICT(stock_code) DO UPDATE SET corp_code=excluded.corp_code,name=excluded.name,updated_at=now()`,
      [rows.map((r) => r.stockCode), rows.map((r) => r.corpCode), rows.map((r) => r.name)]);
  }
  return (await c.query<{ corp_code: string }>('SELECT corp_code FROM dart_corps WHERE stock_code=$1', [symbol])).rows[0]?.corp_code ?? null;
}

const dartAccounts: Record<string, keyof Year> = {
  매출액: 'revenue', 수익: 'revenue', 영업수익: 'revenue', 영업이익: 'operatingIncome', '영업이익(손실)': 'operatingIncome', 당기순이익: 'netIncome', '당기순이익(손실)': 'netIncome',
  자산총계: 'assets', 부채총계: 'liabilities', 자본총계: 'equity', 유동자산: 'currentAssets', 유동부채: 'currentLiabilities', 자본금: 'capital',
};
const amount = (v: unknown) => { const s = String(v ?? '').replace(/,/g, '').trim(); return /^-?\d+$/.test(s) ? Number(s) : null; };
/** OpenDART 단일회사 주요계정 (fnlttSinglAcnt): consolidated when present, three fiscal years per report. */
export function parseDartAccounts(body: { status?: string; list?: Record<string, string>[] }, year: number): Year[] | null {
  if (body.status !== '000' || !body.list?.length) return null;
  const consolidated = body.list.some((r) => r.fs_div === 'CFS');
  const rows = body.list.filter((r) => r.fs_div === (consolidated ? 'CFS' : 'OFS'));
  const years = [empty(year), empty(year - 1), empty(year - 2)];
  for (const r of rows) {
    const key = dartAccounts[(r.account_nm ?? '').replace(/\s/g, '')];
    if (!key) continue;
    for (const [i, col] of ['thstrm_amount', 'frmtrm_amount', 'bfefrmtrm_amount'].entries())
      if (years[i][key] == null) (years[i] as Record<string, number | null>)[key] = amount(r[col]);
  }
  return years.filter((y) => y.assets != null || y.revenue != null);
}
async function koreanStatements(key: string, corp: string, now: Date, fetcher: Fetcher): Promise<Statements | null> {
  // 사업보고서 for last year is filed by the end of March; before that, the year before is the newest.
  for (const year of [now.getUTCFullYear() - 1, now.getUTCFullYear() - 2]) {
    const url = 'https://opendart.fss.or.kr/api/fnlttSinglAcnt.json?' + new URLSearchParams({ crtfc_key: key, corp_code: corp, bsns_year: String(year), reprt_code: '11011' });
    const res = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw Error('OpenDART 재무 응답 ' + res.status);
    const body = await res.json() as { status?: string; list?: Record<string, string>[] };
    if (body.status !== '000' && body.status !== '013') throw Error('OpenDART 요청 재시도 대기');
    const years = parseDartAccounts(body, year);
    if (years?.length) return { market: 'KR', unit: 'KRW', source: '금융감독원 OpenDART · ' + year + '년 사업보고서 주요계정', basis: body.list!.some((r) => r.fs_div === 'CFS') ? '연결' : '별도', years };
  }
  return null;
}

type Fact = { end?: string; start?: string; val?: number; form?: string; fp?: string; fy?: number; filed?: string };
const usTags: [keyof Year, string[], 'flow' | 'stock'][] = [
  ['revenue', ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'], 'flow'],
  ['operatingIncome', ['OperatingIncomeLoss'], 'flow'], ['netIncome', ['NetIncomeLoss'], 'flow'],
  ['operatingCashFlow', ['NetCashProvidedByUsedInOperatingActivities'], 'flow'],
  ['assets', ['Assets'], 'stock'], ['liabilities', ['Liabilities'], 'stock'],
  ['equity', ['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest', 'StockholdersEquity'], 'stock'],
  ['currentAssets', ['AssetsCurrent'], 'stock'], ['currentLiabilities', ['LiabilitiesCurrent'], 'stock'],
];
/** Annual 10-K values from SEC companyfacts, by fiscal year end; flows must span about a year. */
export function parseCompanyFacts(facts: Record<string, Record<string, { units?: Record<string, Fact[]> }>>): Year[] {
  const gaap = facts['us-gaap'] ?? {};
  const byYear = new Map<number, Year>();
  for (const [key, tags, kind] of usTags) {
    for (const tag of tags) {
      const rows = (gaap[tag]?.units?.USD ?? []).filter((f) => f.end && typeof f.val === 'number' && /^10-K(\/A)?$/.test(f.form ?? '') &&
        (kind === 'stock' || (f.start && (Date.parse(f.end!) - Date.parse(f.start)) / 86400000 > 350 && (Date.parse(f.end!) - Date.parse(f.start)) / 86400000 < 380)));
      rows.sort((a, b) => (b.filed ?? '').localeCompare(a.filed ?? ''));
      for (const f of rows) {
        const year = Number(f.end!.slice(0, 4)) - (Number(f.end!.slice(5, 7)) <= 3 ? 1 : 0); // a March year-end belongs to the prior fiscal year
        const y = byYear.get(year) ?? empty(year);
        if (y[key] == null) (y as Record<string, number | null>)[key] = f.val!;
        byYear.set(year, y);
      }
      // A company can change its revenue tag between filings. Keep looking
      // for missing years while preserving the preferred tag for each year.
    }
  }
  // Total assets alone are usable for US company size. healthScore returns
  // null when none of the ten financial checks can be evaluated.
  return [...byYear.values()].filter((y) => y.assets != null).sort((a, b) => b.year - a.year).slice(0, 3);
}

const pct = (v: number | null) => (v == null ? '—' : (Math.round(v * 10) / 10).toFixed(1) + '%');
const ratio = (a: number | null, b: number | null) => (a == null || b == null || b === 0 ? null : (a / b) * 100);
const growth = (now: number | null, before: number | null) => (now == null || before == null || before <= 0 ? null : ((now - before) / before) * 100);
/** Ten checks, each pass 10 / warn 5 / fail 0; the score is scaled over the checks that have data. */
export function healthScore(s: Statements) {
  const [y, older] = s.years;
  // Missing annual statements are omitted by the parsers. Never treat a
  // non-adjacent year as last year's income, growth or opening balance.
  const p = older?.year === y.year - 1 ? older : undefined;
  const profit: Check['state'] = y.netIncome == null ? 'na' : y.netIncome <= 0 ? 'fail'
    : p?.netIncome == null ? 'na' : p.netIncome > 0 ? 'pass' : 'warn';
  const avg = (k: keyof Year) => (y[k] != null && p?.[k] != null ? ((y[k] as number) + (p[k] as number)) / 2 : (y[k] as number | null));
  const eq = avg('equity');
  // With no positive equity, ROE and the debt ratio say nothing useful: ROE is left out and the debt check fails.
  const roa = ratio(y.netIncome, avg('assets')), roe = eq != null && eq > 0 ? ratio(y.netIncome, eq) : null;
  const opm = ratio(y.operatingIncome, y.revenue), npm = ratio(y.netIncome, y.revenue);
  const debt = ratio(y.liabilities, y.equity), current = ratio(y.currentAssets, y.currentLiabilities);
  const tri = (v: number | null, good: number, ok: number, higher = true): Check['state'] =>
    v == null ? 'na' : (higher ? v >= good : v <= good) ? 'pass' : (higher ? v >= ok : v <= ok) ? 'warn' : 'fail';
  const checks: Check[] = [
    { group: '수익성', label: 'ROA', state: tri(roa, 5, 0), value: pct(roa), rule: '5% 이상 좋음 · 0% 이상 보통' },
    { group: '수익성', label: 'ROE', state: tri(roe, 10, 0), value: pct(roe), rule: '10% 이상 좋음 · 0% 이상 보통' },
    { group: '수익성', label: '영업이익률', state: tri(opm, 10, 0), value: pct(opm), rule: '10% 이상 좋음 · 0% 이상 보통' },
    { group: '수익성', label: '순이익률', state: tri(npm, 5, 0), value: pct(npm), rule: '5% 이상 좋음 · 0% 이상 보통' },
    { group: '성장', label: '매출 성장', state: tri(growth(y.revenue, p?.revenue ?? null), 5, 0), value: pct(growth(y.revenue, p?.revenue ?? null)), rule: '전년 대비 5% 이상 좋음 · 0% 이상 보통' },
    { group: '성장', label: '영업이익 성장', state: tri(growth(y.operatingIncome, p?.operatingIncome ?? null), 5, 0), value: pct(growth(y.operatingIncome, p?.operatingIncome ?? null)), rule: '전년 대비 5% 이상 좋음 · 0% 이상 보통 (전년 적자면 계산 안 함)' },
    { group: '건전성', label: '부채비율', state: y.equity != null && y.equity <= 0 ? 'fail' : tri(debt, 100, 200, false), value: y.equity != null && y.equity <= 0 ? '자본잠식' : pct(debt), rule: '부채/자본 100% 이하 좋음 · 200% 이하 보통' },
    { group: '건전성', label: '유동비율', state: tri(current, 150, 100), value: pct(current), rule: '유동자산/유동부채 150% 이상 좋음 · 100% 이상 보통' },
    { group: '건전성', label: '자본 상태', value: y.equity == null ? '—' : y.equity <= 0 ? '완전 자본잠식' : y.capital != null && y.equity < y.capital ? '부분 자본잠식' : '잠식 없음',
      state: y.equity == null ? 'na' : y.equity <= 0 ? 'fail' : y.capital != null && y.equity < y.capital ? 'warn' : 'pass', rule: '자본총계가 자본금보다 크면 좋음' },
    s.market === 'US' && y.operatingCashFlow != null && y.netIncome != null
      ? { group: '건전성', label: '이익의 질', state: y.operatingCashFlow >= y.netIncome ? 'pass' : y.operatingCashFlow > 0 ? 'warn' : 'fail',
        value: (y.operatingCashFlow >= y.netIncome ? '영업현금흐름 ≥ 순이익' : '영업현금흐름 < 순이익'), rule: '영업현금흐름이 순이익 이상이면 좋음' }
      : { group: '건전성', label: '흑자 지속', state: profit,
        value: profit === 'na' ? '—' : profit === 'pass' ? '2년 연속 흑자' : profit === 'warn' ? '흑자 전환' : y.netIncome === 0 ? '손익분기' : '적자',
        rule: '2년 연속 순이익 흑자면 좋음' },
  ];
  const used = checks.filter((c) => c.state !== 'na');
  const score = used.length ? Math.round((used.reduce((sum, c) => sum + (c.state === 'pass' ? 10 : c.state === 'warn' ? 5 : 0), 0) / (used.length * 10)) * 100) : null;
  const groups = (['수익성', '성장', '건전성'] as const).map((g) => {
    const xs = checks.filter((c) => c.group === g && c.state !== 'na');
    return { group: g, score: xs.length ? Math.round((xs.reduce((s2, c) => s2 + (c.state === 'pass' ? 10 : c.state === 'warn' ? 5 : 0), 0) / (xs.length * 10)) * 100) : null };
  });
  return { score, groups, checks };
}

export const financialCacheDays = 7;
// Issuer codes are public and shared by all symbols. Do not retain headers or credentials.
const secLists = new WeakMap<Fetcher, { until: number; symbols: Map<string, number> }>();
async function secCode(fetcher: Fetcher, headers: Record<string, string>, symbol: string, now: Date, cacheKey: Fetcher) {
  let list = secLists.get(cacheKey);
  if (!list || list.until <= +now) {
    const response = await fetcher('https://www.sec.gov/files/company_tickers.json', { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw Error('SEC 발행사 목록 확인 대기');
    const entries = Object.values(await response.json() as Record<string, { ticker: string; cik_str: number }>);
    const symbols = new Map<string, number>();
    for (const t of entries) if (t.ticker && Number.isSafeInteger(t.cik_str)) symbols.set(t.ticker.toUpperCase(), t.cik_str);
    if (!symbols.size) throw Error('SEC 발행사 목록 확인 대기');
    list = { until: +now + 86400_000, symbols };
    secLists.set(cacheKey, list);
  }
  return list.symbols.get(symbol.replaceAll('.', '-'));
}
/** Cached statements and score for one symbol. Without a DART key (KR) or SEC contact (US) it says what is missing. */
export async function financialHealth(c: Client, market: 'KR' | 'US', symbol: string, opts: { dartKey?: string | null; secAgent?: string | null; fixture?: boolean; now?: Date; fetcher?: Fetcher; signal?: AbortSignal } = {}) {
  const now = opts.now ?? new Date(), transport = opts.fetcher ?? fetch;
  const fetcher: Fetcher = (input,init) => {
    opts.signal?.throwIfAborted();
    const signal = opts.signal && init?.signal ? AbortSignal.any([opts.signal,init.signal]) : opts.signal ?? init?.signal;
    return transport(input,{...init,signal,redirect:'error'});
  };
  const cached = (await c.query<{ data: Statements | null; fetched_at: Date; error: string | null }>(
    `SELECT data,fetched_at,error FROM financial_snapshots WHERE market=$1 AND symbol=$2 AND ($5 OR fetched_at > $3::timestamptz - make_interval(days => $4))`,
    [market, symbol, now, financialCacheDays, !!opts.fixture])).rows[0];
  const note = '참고용 · 업종 비교 없음 · 최근 사업연도 연간 수치 기준';
  const shape = (data: Statements | null, fetchedAt: Date | null, notice: string | null) =>
    ({ market, symbol, statements: data, health: data?.years.length ? healthScore(data) : null, fetchedAt, notice, note });
  if (cached) return shape(cached.data, cached.fetched_at, cached.error);
  if (opts.fixture) return shape(null, null, '합성 계좌 · 외부 재무 자료를 조회하지 않습니다.');
  let data: Statements | null = null, error: string | null = null;
  try {
    if (market === 'KR') {
      if (!opts.dartKey) return shape(null, null, 'OpenDART 키를 등록하면 재무 체력을 계산합니다.');
      const corp = await corpCode(c, opts.dartKey, symbol, fetcher);
      data = corp ? await koreanStatements(opts.dartKey, corp, now, fetcher) : null;
      if (!data) error = corp ? '최근 사업보고서 주요계정이 없습니다.' : 'DART 회사 코드를 찾지 못했습니다(ETF·리츠 등은 해당 없음).';
    } else {
      if (!opts.secAgent) return shape(null, null, 'SEC 조회용 연락처를 등록하면 재무 체력을 계산합니다(키 등록 -Provider SEC).');
      const headers = { 'User-Agent': opts.secAgent };
      const cik = await secCode(fetcher, headers, symbol, now, transport);
      if (!cik) error = 'SEC 발행사 번호를 찾지 못했습니다.';
      else {
        const res = await fetcher('https://data.sec.gov/api/xbrl/companyfacts/CIK' + String(cik).padStart(10, '0') + '.json', { headers, signal: AbortSignal.timeout(30_000) });
        if (!res.ok && res.status !== 404) throw Error('SEC 응답 ' + res.status);
        const years = res.status === 404 ? [] : parseCompanyFacts(((await res.json()) as { facts?: Record<string, Record<string, { units?: Record<string, Fact[]> }>> }).facts ?? {});
        if (years.length) data = { market: 'US', unit: 'USD', source: 'SEC XBRL companyfacts · 10-K 연간', basis: '연결', years, cik: String(cik).padStart(10,'0') };
        else error = '10-K 연간 수치가 없습니다(20-F·40-F 외국 기업은 해당 없음).';
      }
    }
  } catch {
    // Transport exceptions may contain request URLs including the DART key.
    return shape(null, null, '공식 재무 자료 수신 대기');
  }
  opts.signal?.throwIfAborted();
  await c.query(`INSERT INTO financial_snapshots(market,symbol,data,error,fetched_at) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(market,symbol) DO UPDATE SET data=excluded.data,error=excluded.error,fetched_at=excluded.fetched_at
    WHERE financial_snapshots.fetched_at <= excluded.fetched_at AND
          (financial_snapshots.data IS NULL OR excluded.data IS NOT NULL)`, [market, symbol, data ? JSON.stringify(data) : null, error, now]);
  return shape(data, now, error);
}
