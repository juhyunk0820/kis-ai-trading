import { db } from './db.ts';
import { archiveMarkdown } from './archive-markdown.ts';
import type { PoolClient } from 'pg';

const categories = [
  { id: 'market_brief', label: '장전 시장 보고서' }, { id: 'trade_review', label: '매매 결과 보고서' },
  { id: 'portfolio_review', label: '정기 포트폴리오 평가서' }, { id: 'manual', label: '일반 평가서' },
  { id: 'ax_market', label: 'AX 시장 평가서' }, { id: 'ax_portfolio', label: 'AX 주문 연계 평가서' },
  { id: 'scheduled', label: '추가 예약 평가서' }, { id: 'kr_close', label: '국내 마감 일지' },
  { id: 'us_close', label: '미국 마감 일지' }, { id: 'other', label: '기타 보고서' },
];
const reportCategory = "CASE WHEN kind IN ('market_brief','trade_review','portfolio_review','ax_market','ax_portfolio') THEN kind "
  + "WHEN kind IS NOT NULL THEN 'other' WHEN id LIKE 'R-CLOSE-KR-%' THEN 'kr_close' "
  + "WHEN id LIKE 'R-CLOSE-US-%' THEN 'us_close' WHEN id LIKE 'R-KST-%' OR id LIKE 'R-SCH-%' THEN 'scheduled' ELSE 'manual' END";
const questionStatus = "CASE WHEN status='pending' AND as_of < now()-interval '5 minutes' THEN 'interrupted' ELSE status END";
const pageSize = 20;
const timestampFormat = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const validId = (v: string) => v.length > 0 && v.length <= 200 && !/[\u0000-\u001F]/.test(v);
const questionId = (v: string) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const invalid = () => ({ status: 400, body: { error: '검색 조건 또는 다음 페이지 위치를 확인하세요.' } });

function reportCursor(value: string): [string, string] | undefined {
  try {
    const pair: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(v => typeof v === 'string')) return;
    const [at, id] = pair;
    if (!validId(id) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(at)) return;
    const date = new Date(at);
    if (Number.isFinite(date.valueOf()) && date.toISOString() === at.slice(0, 23) + 'Z' && date.getUTCFullYear() > 0) return [at, id];
  } catch { /* Unexpected bookmark or filter. */ }
}

/** Route after dashboard session authentication; the Lab's report token cannot access this route. */
export async function readArchive(path: string, params: URLSearchParams, owner: boolean, store: Pick<PoolClient,'query'> = db) {
  const match = /^\/api\/archive\/(questions|reports)(?:\/([^/]+))?$/.exec(path);
  const missing = { status: 404, body: { error: '보관함에서 기록을 찾지 못했습니다.' } };
  if (!match) return missing;
  const reports = match[1] === 'reports';
  if (!owner && !reports) return { status: 403, body: { error: '질문 기록은 오너 로그인 후 볼 수 있습니다.' } };
  if (match[2]) {
    let id;
    try { id = decodeURIComponent(match[2]); } catch { return invalid(); }
    if (!validId(id) || (!reports && !questionId(id))) return invalid();
    const { rows } = await store.query(reports
      ? `SELECT id,title,body,as_of AS "asOf",scheduled_for AS "scheduledFor",sources,
          analysis_status AS status,${reportCategory} AS kind FROM reports WHERE id=$1`
      : `SELECT id::text,question AS title,answer AS body,as_of AS "asOf",sources,${questionStatus} AS status
          FROM chat_messages WHERE id=$1::bigint`, [id]);
    const item = rows[0];
    return item ? { status: 200, body: { ...item, blocks: archiveMarkdown(item.body) } } : missing;
  }
  const search = (params.get('q') ?? '').trim();
  const kind = params.get('kind') || '';
  const cursor = params.get('cursor') || '';
  if (search.length > 160 || search.includes('\0') || cursor.length > 800) return invalid();
  if (kind && (!reports || !categories.some(c => c.id === kind))) return invalid();
  const position = reports && cursor ? reportCursor(cursor) : undefined;
  if (cursor && (reports ? !position : !questionId(cursor))) return invalid();
  const query = reports
    ? `SELECT id,title,as_of AS "asOf",scheduled_for AS "scheduledFor",analysis_status AS status,
         ${reportCategory} AS kind,to_char(as_of AT TIME ZONE 'UTC','${timestampFormat}') AS ordering
       FROM reports WHERE ($1='' OR strpos(lower(title||E'\n'||body),lower($1))>0)
         AND ($2='' OR ${reportCategory}=$2)
         AND ($3::timestamptz IS NULL OR (as_of,id)<($3::timestamptz,$4::text))
       ORDER BY as_of DESC,id DESC LIMIT $5`
    : `SELECT id::text,question AS title,as_of AS "asOf",${questionStatus} AS status FROM chat_messages
       WHERE ($1='' OR strpos(lower(question||E'\n'||answer),lower($1))>0)
         AND ($2::bigint IS NULL OR chat_messages.id<$2::bigint)
       ORDER BY chat_messages.id DESC LIMIT $3`;
  const args = reports ? [search, kind, position?.[0] ?? null, position?.[1] ?? null, pageSize+1]
    : [search, cursor || null, pageSize+1];
  const { rows } = await store.query(query, args);
  const page = rows.slice(0, pageSize);
  const end = page.at(-1);
  const next = rows.length > pageSize && end
    ? (reports ? Buffer.from(JSON.stringify([end.ordering, end.id])).toString('base64url') : end.id) : null;
  return { status: 200, body: { items: page.map(({ordering, ...row}) => row), next, categories: reports ? categories : [] } };
}
