import type { PoolClient } from 'pg';

type Client = Pick<PoolClient, 'query'>;
export type Group = 'investor' | 'company' | 'fund';
export type GuruSeed = { cik: string; name: string; manager: string; grp: Group; intro: string; expect: RegExp };

// SEC 13F-HR filers. The collector checks the SEC entity name against `expect` before storing anything, so a wrong CIK shows up as an error, not as someone else's holdings.
export const gurus: GuruSeed[] = [
  { cik: '0001067983', name: '워런 버핏', manager: 'Berkshire Hathaway', grp: 'investor', intro: '장기 가치투자, 소수 종목 집중', expect: /berkshire/i },
  { cik: '0001649339', name: '마이클 버리', manager: 'Scion Asset Management', grp: 'investor', intro: '역발상·하락 베팅으로 알려진 운용사', expect: /scion/i },
  { cik: '0001336528', name: '빌 애크먼', manager: 'Pershing Square Capital Management', grp: 'investor', intro: '소수 대형주 집중, 행동주의', expect: /pershing/i },
  { cik: '0001350694', name: '레이 달리오', manager: 'Bridgewater Associates', grp: 'investor', intro: '거시 분산 운용', expect: /bridgewater/i },
  { cik: '0001709323', name: '리루', manager: 'Himalaya Capital Management', grp: 'investor', intro: '버핏·멍거식 가치투자, 소수 종목', expect: /himalaya/i },
  { cik: '0001061768', name: '세스 클라만', manager: 'Baupost Group', grp: 'investor', intro: '안전마진 중심 가치투자', expect: /baupost/i },
  { cik: '0001656456', name: '데이비드 테퍼', manager: 'Appaloosa', grp: 'investor', intro: '경기 전환점 베팅', expect: /appaloosa/i },
  { cik: '0001536411', name: '스탠리 드러켄밀러', manager: 'Duquesne Family Office', grp: 'investor', intro: '거시·성장주 혼합', expect: /duquesne/i },
  { cik: '0001040273', name: '대니얼 롭', manager: 'Third Point', grp: 'investor', intro: '행동주의·이벤트 투자', expect: /third point/i },
  { cik: '0001079114', name: '데이비드 아인혼', manager: 'Greenlight Capital', grp: 'investor', intro: '가치투자·공매도 병행', expect: /greenlight/i },
  { cik: '0000921669', name: '칼 아이칸', manager: 'Icahn', grp: 'investor', intro: '행동주의 대주주 투자', expect: /icahn/i },
  { cik: '0000949509', name: '하워드 막스', manager: 'Oaktree Capital Management', grp: 'investor', intro: '부실채권·역발상', expect: /oaktree/i },
  { cik: '0001029160', name: '조지 소로스', manager: 'Soros Fund Management', grp: 'investor', intro: '거시 투자', expect: /soros/i },
  { cik: '0001697748', name: '캐시 우드', manager: 'ARK Investment Management', grp: 'investor', intro: '혁신 성장주', expect: /\bark\b/i },
  { cik: '0001166559', name: '게이츠 재단 트러스트', manager: 'Bill & Melinda Gates Foundation Trust', grp: 'company', intro: '빌 게이츠 재단의 투자 자산', expect: /gates/i },
  { cik: '0000783412', name: '데일리 저널', manager: 'Daily Journal Corp', grp: 'company', intro: '찰리 멍거가 이끌던 회사의 투자 포트폴리오', expect: /daily journal/i },
  { cik: '0001608046', name: '국민연금', manager: 'National Pension Service', grp: 'fund', intro: '한국 국민연금의 미국 상장 주식', expect: /national pension/i },
  { cik: '0001374170', name: '노르웨이 국부펀드', manager: 'Norges Bank (NBIM)', grp: 'fund', intro: '세계 최대 국부펀드', expect: /norges/i },
  { cik: '0001441689', name: '한국투자공사', manager: 'Korea Investment Corp', grp: 'fund', intro: '한국 국부펀드', expect: /korea investment/i },
  { cik: '0001767640', name: '사우디 PIF', manager: 'Public Investment Fund', grp: 'fund', intro: '사우디아라비아 국부펀드', expect: /public investment fund/i },
];

export type Row = { cusip: string; putCall: '' | 'put' | 'call'; issuer: string; title: string; shares: number; value: number };
const tag = (block: string, name: string) => {
  const m = new RegExp('<(?:\\w+:)?' + name + '\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?' + name + '>', 'i').exec(block);
  return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").trim() : '';
};

/** Parses a 13F information table. Values before 2023-01-03 were filed in thousands of dollars; later ones in dollars. Rows are summed per CUSIP and option kind. */
export function parseInfoTable(xml: string, filed: string): Row[] {
  const scale = filed < '2023-01-03' ? 1000 : 1;
  const rows = new Map<string, Row>();
  for (const m of xml.matchAll(/<(?:\w+:)?infoTable\b[^>]*>([\s\S]*?)<\/(?:\w+:)?infoTable>/gi)) {
    const b = m[1];
    const cusip = tag(b, 'cusip').toUpperCase();
    if (!/^[0-9A-Z]{9}$/.test(cusip)) continue;
    if (tag(b, 'sshPrnamtType').toUpperCase() === 'PRN') continue; // principal amounts (bonds) are not share counts
    const pc = tag(b, 'putCall').toLowerCase();
    const putCall = pc === 'put' || pc === 'call' ? pc : '';
    const shares = Number(tag(b, 'sshPrnamt').replace(/,/g, '')) || 0;
    const value = (Number(tag(b, 'value').replace(/,/g, '')) || 0) * scale;
    const key = cusip + ':' + putCall;
    const row = rows.get(key);
    if (row) { row.shares += shares; row.value += value; }
    else rows.set(key, { cusip, putCall, issuer: tag(b, 'nameOfIssuer'), title: tag(b, 'titleOfClass'), shares, value });
  }
  return [...rows.values()];
}

export type Change = 'new' | 'added' | 'reduced' | 'same' | 'sold' | 'unknown';
/** Compares share counts with the previous period. Sold positions come back with zero shares so the table can show them. */
export function diffHoldings(current: Row[], previous: Row[] | null): (Row & { change: Change; changePct: number | null })[] {
  if (!previous) return current.map((r) => ({ ...r, change: 'unknown', changePct: null }));
  const before = new Map(previous.map((r) => [r.cusip + ':' + r.putCall, r]));
  const out = current.map((r) => {
    const p = before.get(r.cusip + ':' + r.putCall);
    before.delete(r.cusip + ':' + r.putCall);
    if (!p || p.shares <= 0) return { ...r, change: 'new' as Change, changePct: null };
    const pct = Math.round(((r.shares - p.shares) / p.shares) * 10000) / 100;
    return { ...r, change: (pct > 0 ? 'added' : pct < 0 ? 'reduced' : 'same') as Change, changePct: pct };
  });
  for (const p of before.values()) if (p.shares > 0) out.push({ ...p, shares: 0, value: 0, change: 'sold', changePct: -100 });
  return out;
}

type Fetcher = typeof fetch;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function secGet(url: string, agent: string, fetcher: Fetcher, maxBytes = 30_000_000) {
  await pause(150); // SEC asks for at most 10 requests a second
  const res = await fetcher(url, { headers: { 'User-Agent': agent, Accept: 'application/json, application/xml, text/xml' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw Error('SEC 응답 ' + res.status);
  const text = await res.text();
  if (text.length > maxBytes) throw Error('SEC 자료 크기 초과');
  return text;
}
const archive = (cik: string, accession: string) => 'https://www.sec.gov/Archives/edgar/data/' + Number(cik) + '/' + accession.replace(/-/g, '');
// Before atomic imports a failed bulk insert could leave only the filing
// header. Use the same completeness check for retries, comparisons and reads.
const hasHoldings = 'EXISTS (SELECT 1 FROM guru_holdings h WHERE h.filing_id=guru_filings.id)';

/** Fetches each investor's two newest 13F-HR periods that are not stored yet. Returns how many filings were added. */
export async function collectGurus(c: Client, agent: string, fetcher: Fetcher = fetch, list = gurus) {
  let added = 0;
  for (const g of list) {
    const { rows: [inv] } = await c.query<{ id: string }>(
      `INSERT INTO guru_investors(cik,name,manager,grp,intro) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(cik) DO UPDATE SET name=excluded.name,manager=excluded.manager,grp=excluded.grp,intro=excluded.intro RETURNING id::text`,
      [g.cik, g.name, g.manager, g.grp, g.intro]);
    try {
      const sub = JSON.parse(await secGet('https://data.sec.gov/submissions/CIK' + g.cik + '.json', agent, fetcher)) as {
        name: string; filings: { recent: { accessionNumber: string[]; filingDate: string[]; reportDate: string[]; form: string[] } } };
      if (!g.expect.test(sub.name)) throw Error('CIK 확인 필요: SEC 등록명 ' + sub.name);
      await c.query('UPDATE guru_investors SET sec_name=$2,checked_at=now(),error=NULL WHERE id=$1', [inv.id, sub.name]);
      const r = sub.filings.recent, byPeriod = new Map<string, { accession: string; filed: string; period: string }>();
      for (let i = 0; i < r.form.length; i++) {
        if (r.form[i] !== '13F-HR' || !r.reportDate[i]) continue;
        const f = { accession: r.accessionNumber[i], filed: r.filingDate[i], period: r.reportDate[i] };
        const seen = byPeriod.get(f.period);
        if (!seen || seen.filed < f.filed) byPeriod.set(f.period, f);
      }
      const wanted = [...byPeriod.values()].sort((a, b) => b.period.localeCompare(a.period)).slice(0, 2).reverse();
      for (const f of wanted) {
        if ((await c.query(`SELECT 1 FROM guru_filings WHERE accession=$1 AND ${hasHoldings}`, [f.accession])).rowCount) continue;
        const base = archive(g.cik, f.accession);
        const index = JSON.parse(await secGet(base + '/index.json', agent, fetcher)) as { directory: { item: { name: string }[] } };
        let rows: Row[] | null = null;
        for (const item of index.directory.item.filter((x) => /\.xml$/i.test(x.name) && !/primary_doc/i.test(x.name))) {
          const xml = await secGet(base + '/' + item.name, agent, fetcher);
          if (/informationTable/i.test(xml)) { rows = parseInfoTable(xml, f.filed); break; }
        }
        if (!rows?.length) throw Error(f.accession + ' 정보표에서 주식·옵션 내역을 확인할 수 없습니다.');
        if (await storeFiling(c, inv.id, { ...f, url: base + '/' + f.accession + '-index.htm' }, rows)) added++;
      }
    } catch (e) {
      await c.query('UPDATE guru_investors SET checked_at=now(),error=$2 WHERE id=$1', [inv.id, e instanceof Error ? e.message.slice(0, 300) : '수집 실패']);
    }
  }
  return added;
}

export async function storeFiling(c: Client, investorId: string, f: { accession: string; period: string; filed: string; url: string }, rows: Row[]) {
  if (!rows.length) throw Error('13F 보유 내역 확인 필요');
  const prev = (await c.query<{ id: string }>(`SELECT id::text FROM guru_filings WHERE investor_id=$1 AND period<$2 AND ${hasHoldings} ORDER BY period DESC,filed DESC LIMIT 1`, [investorId, f.period])).rows[0];
  const previous = prev ? (await c.query<Row>(`SELECT cusip,put_call AS "putCall",issuer,title,shares::float8 AS shares,value::float8 AS value FROM guru_holdings WHERE filing_id=$1 AND change<>'sold'`, [prev.id])).rows : null;
  const stocks = rows.filter((r) => !r.putCall);
  const d = diffHoldings(rows, previous);
  // One statement is atomic for both a pg.Pool and an existing transaction.
  // Repair only a matching orphan, without replacing completed filings.
  const { rows: [filing] } = await c.query<{ id: string }>(
    `WITH filing AS (
       INSERT INTO guru_filings(investor_id,accession,period,filed,url,total_value,positions) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (accession) DO UPDATE SET period=excluded.period,filed=excluded.filed,url=excluded.url,
         total_value=excluded.total_value,positions=excluded.positions,fetched_at=now()
       WHERE guru_filings.investor_id=excluded.investor_id AND NOT ${hasHoldings}
       RETURNING id
     ), details AS (
       INSERT INTO guru_holdings(filing_id,cusip,put_call,issuer,title,shares,value,change,change_pct)
       SELECT filing.id,h.* FROM filing CROSS JOIN unnest($8::text[],$9::text[],$10::text[],$11::text[],
         $12::numeric[],$13::numeric[],$14::text[],$15::numeric[]) h
     ) SELECT id::text FROM filing`,
    [investorId, f.accession, f.period, f.filed, f.url, stocks.reduce((s, r) => s + r.value, 0), stocks.length,
      d.map((r) => r.cusip), d.map((r) => r.putCall), d.map((r) => r.issuer.slice(0, 200)), d.map((r) => r.title.slice(0, 100)),
      d.map((r) => r.shares), d.map((r) => r.value), d.map((r) => r.change), d.map((r) => r.changePct)]);
  return filing?.id;
}

/** Maps unknown CUSIPs to US tickers with OpenFIGI (no key: 10 per request, 25 requests a minute). Misses are cached and retried after 30 days. */
export async function mapCusips(c: Client, fetcher: Fetcher = fetch, requests = 10) {
  const { rows } = await c.query<{ cusip: string }>(
    `SELECT DISTINCT h.cusip FROM guru_holdings h LEFT JOIN cusip_map m ON m.cusip=h.cusip
     WHERE m.cusip IS NULL OR (m.ticker IS NULL AND m.checked_at < now() - interval '30 days') ORDER BY 1 LIMIT $1`, [requests * 10]);
  let mapped = 0;
  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10);
    if (i) await pause(2600);
    const res = await fetcher('https://api.openfigi.com/v3/mapping', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify(batch.map((r) => ({ idType: 'ID_CUSIP', idValue: r.cusip, exchCode: 'US' }))) });
    if (res.status === 429) break;
    if (!res.ok) throw Error('OpenFIGI 응답 ' + res.status);
    const out = await res.json() as { data?: { ticker?: string; name?: string }[] }[];
    for (const [k, r] of batch.entries()) {
      const hit = out[k]?.data?.find((d) => d.ticker);
      await c.query(`INSERT INTO cusip_map(cusip,ticker,name,checked_at) VALUES($1,$2,$3,now())
        ON CONFLICT(cusip) DO UPDATE SET ticker=excluded.ticker,name=excluded.name,checked_at=now()`, [r.cusip, hit?.ticker ?? null, hit?.name ?? null]);
      if (hit) mapped++;
    }
  }
  return mapped;
}

const staleDays = 140;
const latest = `SELECT DISTINCT ON (investor_id) * FROM guru_filings WHERE ${hasHoldings} ORDER BY investor_id, period DESC, filed DESC`;

async function heldTickers(c: Client) {
  const v = (await c.query<{ holdings: { market: string; symbol: string }[] }>(`SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1`)).rows[0];
  return new Set((v?.holdings ?? []).filter((h) => h.market === 'US').map((h) => h.symbol.toUpperCase()));
}

export async function listGurus(c: Client, today = new Date()) {
  const { rows } = await c.query<{ id: string; name: string; manager: string; grp: Group; intro: string; sec_name: string | null; error: string | null; checked_at: Date | null;
    period: string | null; filed: string | null; total: number | null; positions: number | null; fetched_at: Date | null }>(
    `SELECT i.id::text,i.name,i.manager,i.grp,i.intro,i.sec_name,i.error,i.checked_at,f.period::text,f.filed::text,f.total_value::float8 AS total,f.positions,f.fetched_at
     FROM guru_investors i LEFT JOIN (${latest}) f ON f.investor_id=i.id ORDER BY i.id`);
  const cutoff = new Date(today.valueOf() - staleDays * 86400000).toISOString().slice(0, 10);
  const items = rows.map((r) => ({ id: r.id, name: r.name, manager: r.manager, group: r.grp, intro: r.intro, secName: r.sec_name, error: r.error, checkedAt: r.checked_at,
    period: r.period, filed: r.filed, totalValue: r.total, positions: r.positions, stale: !r.period || r.period < cutoff }));
  return { items, picks: await commonPicks(c, cutoff), note: 'SEC 13F 기준 · 분기 말 뒤 최대 45일 늦게 공개 · 미국 상장 주식과 옵션만 · 참고용' };
}

async function commonPicks(c: Client, cutoff: string) {
  const held = await heldTickers(c);
  const { rows } = await c.query<{ cusip: string; issuer: string; ticker: string | null; holders: number; value: number; names: string[] }>(
    `WITH f AS (SELECT l.* FROM (${latest}) l JOIN guru_investors i ON i.id=l.investor_id WHERE i.grp<>'fund' AND l.period >= $1)
     SELECT h.cusip,max(h.issuer) AS issuer,max(m.ticker) AS ticker,count(DISTINCT f.investor_id)::int AS holders,sum(h.value)::float8 AS value,
       array_agg(DISTINCT i.name) AS names
     FROM f JOIN guru_holdings h ON h.filing_id=f.id JOIN guru_investors i ON i.id=f.investor_id LEFT JOIN cusip_map m ON m.cusip=h.cusip
     WHERE h.put_call='' AND h.change<>'sold'
     GROUP BY h.cusip HAVING count(DISTINCT f.investor_id) >= 2 ORDER BY holders DESC, value DESC LIMIT 10`, [cutoff]);
  return rows.map((r) => ({ ...r, mine: !!r.ticker && held.has(r.ticker.toUpperCase()) }));
}

export async function readGuru(c: Client, id: string, today = new Date()) {
  const { rows: [inv] } = await c.query<{ id: string; name: string; manager: string; grp: Group; intro: string; sec_name: string | null; error: string | null; cik: string }>(
    'SELECT id::text,name,manager,grp,intro,sec_name,error,cik FROM guru_investors WHERE id=$1', [id]);
  if (!inv) return null;
  const filings = (await c.query<{ id: string; period: string; filed: string; url: string; total: number; positions: number; fetched_at: Date }>(
    `SELECT id::text,period::text,filed::text,url,total_value::float8 AS total,positions,fetched_at FROM guru_filings WHERE investor_id=$1 AND ${hasHoldings} ORDER BY period DESC, filed DESC LIMIT 2`, [id])).rows;
  const f = filings[0];
  const base = { id: inv.id, name: inv.name, manager: inv.manager, group: inv.grp, intro: inv.intro, secName: inv.sec_name, error: inv.error,
    secUrl: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&type=13F-HR&CIK=' + inv.cik };
  if (!f) return { ...base, filing: null, previousPeriod: null, summary: null, holdings: [], options: [] };
  const held = await heldTickers(c);
  const rows = (await c.query<{ cusip: string; put_call: string; issuer: string; title: string; shares: number; value: number; change: Change; change_pct: number | null; ticker: string | null }>(
    `SELECT h.cusip,h.put_call,h.issuer,h.title,h.shares::float8 AS shares,h.value::float8 AS value,h.change,h.change_pct::float8 AS change_pct,m.ticker
     FROM guru_holdings h LEFT JOIN cusip_map m ON m.cusip=h.cusip WHERE h.filing_id=$1 ORDER BY h.value DESC, h.cusip`, [f.id])).rows;
  const shape = (r: (typeof rows)[number]) => ({ cusip: r.cusip, ticker: r.ticker, issuer: r.issuer, title: r.title, putCall: r.put_call, shares: r.shares, value: r.value,
    weightPct: f.total ? Math.round((r.value / f.total) * 10000) / 100 : 0, change: r.change, changePct: r.change_pct, mine: !!r.ticker && held.has(r.ticker.toUpperCase()) });
  const stocks = rows.filter((r) => !r.put_call).map(shape);
  const live = stocks.filter((r) => r.change !== 'sold');
  const top10 = live.slice(0, 10).reduce((s, r) => s + r.weightPct, 0);
  const counts = Object.fromEntries((['new', 'added', 'reduced', 'sold'] as const).map((k) => [k, stocks.filter((r) => r.change === k).length]));
  const cutoff = new Date(today.valueOf() - staleDays * 86400000).toISOString().slice(0, 10);
  return { ...base, filing: { period: f.period, filed: f.filed, url: f.url, fetchedAt: f.fetched_at, stale: f.period < cutoff }, previousPeriod: filings[1]?.period ?? null,
    summary: { totalValue: f.total, positions: live.length, top10Pct: Math.round(top10 * 100) / 100, ...counts },
    holdings: stocks, options: rows.filter((r) => r.put_call).map(shape) };
}
