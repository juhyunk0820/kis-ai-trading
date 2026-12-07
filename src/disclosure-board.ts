// 공시 보드: every stored DART filing of KOSPI·KOSDAQ companies, grouped by kind, with risk and "내 종목" marks.
import type { PoolClient } from 'pg';
import { riskLabels, riskWindowDays, type RiskCategory } from './dart.ts';

type Client = Pick<PoolClient, 'query'>;
export type Kind = 'risk' | 'earnings' | 'major' | 'ownership' | 'periodic' | 'fair' | 'other';
export const kindLabels: Record<Kind, string> = {
  risk: '위험 공시', earnings: '실적', major: '주요사항', ownership: '지분·소유', periodic: '정기보고서', fair: '공정·자율공시', other: '기타',
};
const kinds: Array<[Exclude<Kind, 'risk' | 'other'>, RegExp]> = [
  ['earnings', /영업\(잠정\)실적|잠정실적|매출액또는손익구조|결산실적/],
  ['periodic', /^(?:\[[^\]]*\])?(?:사업|반기|분기)보고서/],
  ['ownership', /대량보유|소유상황|최대주주|특정증권등|주식등의대량|임원ㆍ주요주주/],
  ['major', /주요사항보고서|결정|합병|분할|양수|양도|자기주식|배당|공급계약|소송/],
  ['fair', /공정공시|자율공시|기업설명회|IR/],
];
/** The board's kind for a report name; a classified risk filing always counts as risk. */
export function kindOf(reportName: string, category: string | null): Kind {
  if (category) return 'risk';
  const name = reportName.replace(/\s+/g, '');
  return kinds.find(([, re]) => re.test(name))?.[0] ?? 'other';
}
/** Link to the filing on DART, only for real 14-digit receipt numbers. */
export const dartUrl = (receipt: string) => (/^\d{14}$/.test(receipt) ? 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + receipt : null);

async function mySymbols(c: Client) {
  const v = (await c.query<{ holdings: { market: string; symbol: string }[] }>('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1')).rows[0];
  const held = new Set((v?.holdings ?? []).filter((h) => h.market === 'KR').map((h) => h.symbol));
  const watched = new Set<string>();
  for (const r of (await c.query<{ s: string[] }>("SELECT signal_symbols AS s FROM strategies WHERE status='signal' AND market='KR'")).rows) for (const s of r.s) watched.add(s);
  return { held, watched };
}

export async function disclosureBoard(c: Client, input: { day?: string | null; scope?: string | null; kind?: string | null; q?: string | null }) {
  const days = (await c.query<{ day: string; n: number }>(
    `SELECT received_date::text AS day,count(*)::int AS n FROM disclosures WHERE market='KR' GROUP BY 1 ORDER BY 1 DESC LIMIT 30`)).rows;
  const day = input.day && days.some((d) => d.day === input.day) ? input.day : days[0]?.day ?? null;
  const scope = input.scope === 'mine' || input.scope === 'risk' ? input.scope : 'all';
  const kind = input.kind && input.kind in kindLabels ? (input.kind as Kind) : null;
  const q = (input.q ?? '').trim().slice(0, 40);
  const fetched = (await c.query<{ at: Date | null }>('SELECT max(fetched_at) AS at FROM disclosure_days')).rows[0]?.at ?? null;
  const { held, watched } = await mySymbols(c);
  if (!day) return { day: null, days, scope, kind, counts: {}, items: [], fetchedAt: fetched, note: '아직 저장된 공시가 없습니다. 운영자가 OpenDART 키를 등록하면 30분마다 수집합니다.' };
  // Risk scope looks back over each severity's window, like the automatic-buy rule; the other scopes show one day.
  const { rows } = await c.query<{ receipt: string; symbol: string; corp: string; report: string; filer: string; day: string; remark: string; category: RiskCategory | null; severity: string | null }>(
    `SELECT receipt_no AS receipt,symbol,corp_name AS corp,report_name AS report,filer,received_date::text AS day,remark,category,severity FROM disclosures
     WHERE market='KR' AND (CASE WHEN $2='risk' THEN category IS NOT NULL AND received_date > $1::date - CASE severity WHEN 'block' THEN $3::int ELSE $4::int END AND received_date <= $1::date
       ELSE received_date=$1::date END)
       AND ($5='' OR corp_name ILIKE '%'||$5||'%' OR symbol=$5 OR report_name ILIKE '%'||$5||'%')
     ORDER BY received_date DESC, receipt_no DESC LIMIT 2000`,
    [day, scope, riskWindowDays.block, riskWindowDays.caution, q.replace(/[%_\\]/g, '')]);
  const all = rows.map((r) => ({
    receiptNo: r.receipt, symbol: r.symbol, corpName: r.corp, reportName: r.report, filer: r.filer, day: r.day, remark: r.remark,
    kind: kindOf(r.report, r.category), risk: r.category ? { label: riskLabels[r.category], severity: r.severity } : null,
    held: held.has(r.symbol), watched: watched.has(r.symbol), url: dartUrl(r.receipt),
  })).filter((r) => scope !== 'mine' || r.held || r.watched);
  const counts = Object.fromEntries((Object.keys(kindLabels) as Kind[]).map((k) => [k, all.filter((r) => r.kind === k).length]));
  const items = (kind ? all.filter((r) => r.kind === kind) : all)
    .sort((a, b) => Number(b.held || b.watched) - Number(a.held || a.watched) || Number(!!b.risk) - Number(!!a.risk)).slice(0, 300);
  return { day, days, scope, kind, counts, total: all.length, items, fetchedAt: fetched,
    note: scope === 'risk' ? '위험 공시는 자동 매수 제외 규칙과 같은 기간(중대 90일·주의 30일)을 보여줍니다.' : 'OpenDART 접수일 기준 · 코스피·코스닥 상장사만 · 내 종목(보유·시그널 대상)과 위험 공시를 먼저 보여줍니다.' };
}
