// 지식 저장소(RAG). 앱이 쌓은 글을 조각으로 나눠 색인하고, AI가 knowledge_search 도구로 근거를 찾게 한다.
// 출처: 보고서, 모델 사용이 허용된 뉴스(research.model_allowed), 공시, 매매 일지, 지난 AX 대화.
// 검색 = 글자 두 개 묶음(bigram) 키워드 순위 + (pgvector와 OpenAI 키가 있으면) 임베딩 유사도, 둘을 RRF로 합친다.
// 한국어 형태소 분석기 없이도 조사·어미가 붙은 말이 걸리도록 bigram을 쓴다.
// as_of를 주면 그 시각까지 앱이 알고 있던 글만 찾는다(백테스트·장전 판단에서 미래 정보 차단).
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { credentials, mode } from './config.ts';
import { embedTexts, type ModelKey } from './model.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import { traceSpan } from './tracing.ts';
import {bindScope,ontologyEnabled} from './ontology.ts';
import {ontologyMatchSql} from './ontology-editions.ts';
import {allowedNews} from './news-permission.ts';

export type KbKind = 'report' | 'news' | 'disclosure' | 'journal' | 'chat';
export const kbKinds: Record<KbKind, string> = { report: '보고서', news: '뉴스', disclosure: '공시', journal: '매매 일지', chat: '지난 AX 대화' };
type Doc = { id: string; kind: KbKind; title: string; body: string; market: string | null; symbol: string | null; knownAt: Date };

/** Words → overlapping two-character pieces (Hangul, letters, digits), plus whole ASCII words. Lowercased. */
export function bigrams(text: string): string[] {
  const out = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/^[a-z0-9]+$/.test(word)) { if (word.length >= 2) out.add(word); continue; }
    if (word.length === 1) continue;
    for (let i = 0; i + 1 < word.length; i++) out.add(word.slice(i, i + 2));
  }
  return [...out].slice(0, 4000);
}
/** ~800-character pieces on paragraph or sentence boundaries, with a 100-character overlap. */
export function chunk(text: string, size = 800, overlap = 100): string[] {
  const clean = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const out: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start + size / 2, end);
      const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf('다. '), window.lastIndexOf('。'));
      if (cut > 0) end = start + size / 2 + cut + 1;
    }
    out.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out.filter(Boolean);
}
const termsSql = (terms: string[]) => terms.map((t) => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).join(' ');

type Row = Record<string, any>;
type Source = { kind: KbKind; select: string; from: string; time: string; id: string; where: string; doc: (r: Row) => Doc };
/**
 * Each source is read in (time, id) order from its own checkpoint, plus everything of the last two days again
 * (unchanged documents are skipped by hash). The second read catches rows whose content changes after they appear:
 * a report's analysis, a journal entry stored later than its broker time.
 */
const sources: Source[] = [
  { kind: 'report', select: 'id,title,body,as_of', from: 'reports', time: 'as_of', id: 'id',
    // A pending daily report gets its analysis later; it is indexed once ready. Its analysis is written for as_of.
    where: "analysis_status='ready'",
    doc: (r) => ({ id: 'report:' + r.id, kind: 'report', title: r.title, body: r.body, market: null, symbol: null, knownAt: r.as_of }) },
  { kind: 'news', select: 'id,market,title,summary,greatest(as_of,received_at,source_updated_at) AS known', from: 'research r', time: 'received_at', id: 'id', where: allowedNews,
    doc: (r) => ({ id: 'news:' + r.id, kind: 'news', title: r.title, body: r.title + '\n' + r.summary, market: r.market, symbol: null, knownAt: r.known }) },
  { kind: 'disclosure', select: 'receipt_no,market,symbol,corp_name,report_name,filer,received_date,remark,category,fetched_at', from: 'disclosures',
    time: 'fetched_at', id: 'receipt_no', where: 'true',
    doc: (r) => ({ id: 'disclosure:' + r.receipt_no, kind: 'disclosure', title: r.corp_name + ' · ' + r.report_name, market: r.market, symbol: r.symbol, knownAt: r.fetched_at,
      body: `${r.corp_name}(${r.symbol}) ${r.report_name}. 제출 ${r.filer}, 접수 ${new Date(r.received_date).toISOString().slice(0, 10)}.` +
        (r.remark ? ' 비고 ' + r.remark + '.' : '') + (r.category ? ' 위험 분류 ' + r.category + '.' : '') }) },
  { kind: 'journal', select: 'j.id,j.occurred_at,j.event,j.detail,o.market,o.symbol', from: 'journal j LEFT JOIN orders o ON o.id=j.order_id',
    time: 'j.occurred_at', id: 'j.id', where: 'true',
    doc: (r) => ({ id: 'journal:' + r.id, kind: 'journal', title: '일지 · ' + r.event, body: r.event + ': ' + r.detail, market: r.market, symbol: r.symbol, knownAt: r.occurred_at }) },
  { kind: 'chat', select: 'id,question,answer,as_of', from: 'ax_searchable_chat', time: 'as_of', id: 'id', where: "status='answered'",
    // as_of is when the question arrived; the answer is finished within the turn's five-minute limit, so it counts as known then.
    doc: (r) => ({ id: 'chat:' + r.id, kind: 'chat', title: 'AX 대화 · ' + String(r.question).slice(0, 60), body: '질문: ' + r.question + '\n답: ' + r.answer,
      market: null, symbol: null, knownAt: new Date(new Date(r.as_of).getTime() + 5 * 60_000) }) },
];
export type Checkpoint = { t: string; id: string };
const epoch: Checkpoint = { t: '1970-01-01T00:00:00.000000Z', id: '' };
async function readSource(src: Source, from: Checkpoint, limit: number, through?: Checkpoint) {
  // Never mix a moving lookback window into the forward cursor. A separate,
  // bounded scan catches late edits without pinning page one on busy days.
  const window = through
    ? `AND ${src.time} > now() - interval '2 days' AND (${src.time}, ${src.id}::text) <= ($4::timestamptz,$5::text)`
    : '';
  const { rows } = await db.query(`SELECT ${src.select}, to_char(${src.time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS kb_t, ${src.id}::text AS kb_id FROM ${src.from}
    WHERE ${src.where} AND (${src.time}, ${src.id}::text) > ($1::timestamptz, $2::text) ${window}
    ORDER BY ${src.time}, ${src.id}::text LIMIT $3`, [from.t, from.id, limit + 1, ...(through ? [through.t,through.id] : [])]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  // Use PostgreSQL's ordering (including collation and microseconds).
  const next = last ? { t: last.kb_t as string, id: last.kb_id as string } : from;
  return { docs: page.map(src.doc), next, full: rows.length > limit };
}

export async function vectorReady() {
  return (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='kb_chunks' AND column_name='embedding'`)).rowCount === 1;
}

/** Stores new or changed documents as chunks (keyword terms now, embeddings later). Returns how many documents changed. */
export async function indexDocs(docs: Doc[]) {
  let changed = 0;
  for (const d of docs) {
    const body = d.body.slice(0, 60_000);
    const hash = createHash('sha256').update(d.title + '\n' + body).digest('hex');
    const old = (await db.query('SELECT hash,market,symbol,known_at FROM kb_docs WHERE id=$1', [d.id])).rows[0];
    if (old?.hash === hash) {
      if (old.market !== d.market || old.symbol !== d.symbol || old.known_at.getTime() !== d.knownAt.getTime())
        await db.query('UPDATE kb_docs SET market=$2,symbol=$3,known_at=$4 WHERE id=$1 AND hash=$5',
          [d.id, d.market, d.symbol, d.knownAt, hash]);
      continue;
    }
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO kb_docs(id,kind,title,market,symbol,known_at,hash) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(id) DO UPDATE SET title=$3,market=$4,symbol=$5,known_at=$6,hash=$7,indexed_at=clock_timestamp()`,
        [d.id, d.kind, d.title.slice(0, 300), d.market, d.symbol, d.knownAt, hash]);
      await client.query('DELETE FROM kb_chunks WHERE doc_id=$1', [d.id]);
      const pieces = chunk(body);
      for (let i = 0; i < pieces.length; i++)
        await client.query(`INSERT INTO kb_chunks(doc_id,seq,body,terms) VALUES($1,$2,$3,to_tsvector('simple',$4))`,
          [d.id, i, pieces[i], termsSql(bigrams(d.title + ' ' + pieces[i]))]);
      await client.query('COMMIT');
      changed++;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  return changed;
}

// The index is a cache, not the authority for access. Recheck before sending
// text to the embedding service and before returning search excerpts.
const eligible = `CASE d.kind
  WHEN 'news' THEN EXISTS (SELECT 1 FROM research r WHERE r.id=substr(d.id,6) AND ${allowedNews})
  WHEN 'report' THEN EXISTS (SELECT 1 FROM reports r WHERE r.id=substr(d.id,8) AND r.analysis_status='ready')
  WHEN 'chat' THEN EXISTS (SELECT 1 FROM ax_searchable_chat m WHERE m.id=substr(d.id,6)::bigint AND m.status='answered')
  WHEN 'journal' THEN EXISTS (SELECT 1 FROM journal j WHERE j.id=substr(d.id,9)::bigint)
  WHEN 'disclosure' THEN EXISTS (SELECT 1 FROM disclosures f WHERE f.receipt_no=substr(d.id,12))
  ELSE false END`;

const toVector = (v: number[]) => '[' + v.map((x) => (Number.isFinite(x) ? x : 0).toFixed(7)).join(',') + ']';
/** Embeds chunks that have none yet, `batch` at a time, at most `max` per run (bounded cost). */
export async function embedPending(key: ModelKey, { batch = 64, max = 512, fetcher = fetch }: { batch?: number; max?: number; fetcher?: typeof fetch } = {}) {
  if (!(await vectorReady())) return 0;
  let done = 0;
  while (done < max) {
    const { rows } = await db.query(`SELECT c.id::text,d.title,c.body FROM kb_chunks c JOIN kb_docs d ON d.id=c.doc_id
      WHERE c.embedded_at IS NULL AND ${eligible} ORDER BY c.id LIMIT $1`, [Math.min(batch, max - done)]);
    if (!rows.length) break;
    const vectors = await embedTexts(key, 'kb_embed', rows.map((r) => (r.title + '\n' + r.body).slice(0, 8000)), fetcher);
    for (let i = 0; i < rows.length; i++)
      await db.query('UPDATE kb_chunks SET embedding=$2::public.vector, embedded_at=now() WHERE id=$1', [rows[i].id, toVector(vectors[i])]);
    done += rows.length;
  }
  return done;
}

/** One indexing turn: each source from its checkpoint, then embeddings when a key is registered. */
export async function indexTick(key: ModelKey | null, fetcher: typeof fetch = fetch, pageSize = 1000) {
  const state = (await db.query(`SELECT value FROM worker_state WHERE key='kb-index'`)).rows[0]?.value;
  const checkpoints: Record<string, Checkpoint> = state?.checkpoints ?? {};
  const reviews: Record<string, { cursor: Checkpoint; through: Checkpoint }> = state?.reviews ?? {};
  const continuing = Object.keys(reviews).length > 0;
  await db.query(`DELETE FROM kb_docs d WHERE NOT (${eligible})`);
  let changed = 0, behind = false;
  for (const src of sources) {
    const previous = checkpoints[src.kind] ?? epoch;
    const page = await readSource(src, previous, pageSize);
    changed += await indexDocs(page.docs);
    checkpoints[src.kind] = page.next;
    behind ||= page.full;
    // Don't restart a shorter scan while another source is finishing its sweep.
    if (continuing && !reviews[src.kind]) continue;
    const scan = reviews[src.kind] ?? { cursor: epoch, through: previous };
    const recent = await readSource(src, scan.cursor, pageSize, scan.through);
    changed += await indexDocs(recent.docs);
    if (recent.full) {
      reviews[src.kind] = { cursor: recent.next, through: scan.through };
      behind = true;
    } else delete reviews[src.kind];
  }
  const embedded = key && mode !== 'fixture' ? await embedPending(key, { fetcher }) : 0;
  await db.query(`INSERT INTO worker_state(key,value) VALUES('kb-index',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=now()`,
    [JSON.stringify({ checkpoints, reviews, changed, embedded, behind, at: new Date().toISOString() })]);
  return { changed, embedded, behind };
}

export type Hit = { ref: string; kind: KbKind; kindLabel: string; title: string; knownAt: string; market: string | null; symbol: string | null; text: string; score: number; matchedBy: string[] };
export type SearchInput = { query: string; asOf?: Date | null; kinds?: KbKind[]; symbol?: string | null; limit?: number; ownerLinks?:boolean };
/**
 * Hybrid search. Keyword: bigram terms ranked by ts_rank (OR of the query's pieces). Vector: cosine distance when
 * embeddings exist and a key is given. Both lists (30 each) merge by reciprocal rank (k=60).
 */
export async function searchKnowledge(input: SearchInput, key: ModelKey | null = null, fetcher: typeof fetch = fetch): Promise<Hit[]> {
  const limit = Math.min(Math.max(input.limit ?? 6, 1), 20);
  const terms = bigrams(input.query).map((t) => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).slice(0, 60);
  const linked=Boolean(input.symbol && input.ownerLinks && ontologyEnabled());
  if(linked)await bindScope(db);
  const relation=linked?' OR '+ontologyMatchSql('d','$4','NULL::text','$2'):'';
  // The cache only stores the latest text. A corrected document cannot be
  // backdated to the event it describes. Omit editions we cannot establish.
  const filter = `d.known_at <= least($2::timestamptz,now()) AND ($2 IS NULL OR d.indexed_at <= $2)
    AND (cardinality($3::text[])=0 OR d.kind = ANY($3)) AND ($4::text IS NULL OR d.symbol=$4${relation}) AND ${eligible}`;
  const args = [input.asOf?.toISOString() ?? null, input.kinds ?? [], input.symbol ?? null];
  const lists: { by: string; ids: string[] }[] = [];
  if (terms.length) {
    const { rows } = await db.query(`SELECT c.id::text FROM kb_chunks c JOIN kb_docs d ON d.id=c.doc_id
      WHERE c.terms @@ to_tsquery('simple',$1) AND ${filter}
      ORDER BY ts_rank(c.terms, to_tsquery('simple',$1)) DESC, d.known_at DESC LIMIT 30`, [terms.join(' | '), ...args]);
    lists.push({ by: '키워드', ids: rows.map((r) => r.id) });
  }
  if (key && (await vectorReady()) && (await db.query('SELECT 1 FROM kb_chunks WHERE embedded_at IS NOT NULL LIMIT 1')).rowCount) {
    const [v] = await embedTexts(key, 'kb_query', [input.query.slice(0, 2000)], fetcher).catch(error => {
      // The model call records the failure. Never claim an empty search if no fallback matched.
      if (!lists.some(list => list.ids.length)) throw error;
      return [];
    });
    if (v) {
      const { rows } = await db.query(`SELECT c.id::text FROM kb_chunks c JOIN kb_docs d ON d.id=c.doc_id
        WHERE c.embedding IS NOT NULL AND ${filter}
        ORDER BY c.embedding OPERATOR(public.<=>) $1::public.vector LIMIT 30`, [toVector(v), ...args]);
      lists.push({ by: '의미', ids: rows.map((r) => r.id) });
    }
  }
  const scores = new Map<string, { score: number; by: Set<string> }>();
  for (const l of lists) l.ids.forEach((id, rank) => {
    const s = scores.get(id) ?? { score: 0, by: new Set<string>() };
    s.score += 1 / (60 + rank + 1); s.by.add(l.by); scores.set(id, s);
  });
  const top = [...scores].sort((a, b) => b[1].score - a[1].score).slice(0, limit);
  if (!top.length) return [];
  const { rows } = await db.query(`SELECT c.id::text,c.body,d.id AS doc,d.kind,d.title,d.known_at,d.market,d.symbol FROM kb_chunks c JOIN kb_docs d ON d.id=c.doc_id WHERE c.id = ANY($1::bigint[]) AND ${filter}`,
    [top.map(([id]) => id), ...args]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen=new Set<string>();
  return top.flatMap(([id, s]) => {
    const r = byId.get(id);
    if (!r) return [];
    if(linked && seen.has(r.doc))return [];
    seen.add(r.doc);
    return [{ ref: r.doc, kind: r.kind, kindLabel: kbKinds[r.kind as KbKind], title: r.title, knownAt: new Date(r.known_at).toISOString(), market: r.market, symbol: r.symbol,
      text: r.body, score: Math.round(s.score * 10000) / 10000, matchedBy: [...s.by] }];
  });
}

export async function knowledgeStatus() {
  const { rows: kinds } = await db.query(`SELECT d.kind,count(DISTINCT d.id)::int AS docs,count(c.id)::int AS chunks,count(c.embedded_at)::int AS embedded,max(d.known_at) AS latest
    FROM kb_docs d LEFT JOIN kb_chunks c ON c.doc_id=d.id GROUP BY d.kind ORDER BY d.kind`);
  const last = (await db.query(`SELECT value,updated_at FROM worker_state WHERE key='kb-index'`)).rows[0] ?? null;
  return { vector: await vectorReady(), kinds: kinds.map((k) => ({ ...k, label: kbKinds[k.kind as KbKind] })), lastRun: last ? { ...last.value, updatedAt: last.updated_at } : null };
}

const searchTool: AxTool<{ query: string; as_of?: string; kinds?: KbKind[]; symbol?: string; limit?: number }> = {
  name: 'knowledge_search',
  description: '앱에 쌓인 글(보고서, 뉴스, 공시, 매매 일지, 지난 AX 대화)에서 질문과 관련된 조각을 찾습니다. "지난번 보고서에서 반도체 얘기", "이 종목 최근 공시", "예전에 왜 팔았지?"처럼 과거 기록·맥락이 필요할 때 씁니다. 각 조각의 ref·knownAt(앱이 안 시각)을 근거로 인용하세요. 현재 가격·잔고는 다른 도구로 확인하세요.',
  input: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 300, description: '찾을 내용(문장 그대로 써도 됨)' },
      as_of: { type: 'string', maxLength: 30, pattern: '^\\d{4}-\\d{2}-\\d{2}(T[0-9:.]+(Z|[+-]\\d{2}:\\d{2}))?$', description: '이 시각까지 알던 글만(ISO 날짜·시각). 과거 판단을 재현할 때' },
      kinds: { type: 'array', items: { type: 'string', enum: Object.keys(kbKinds) }, maxItems: 5, description: '글 종류로 거르기' },
      symbol: { type: 'string', maxLength: 12, pattern: '^[A-Z0-9][A-Z0-9.-]{0,11}$', description: '종목 코드로 거르기' },
      limit: { type: 'integer', minimum: 1, maximum: 12, description: '최대 조각 수(기본 6)' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  ownerOnly: true,
  run: async (i,ctx) => {
    const key = mode === 'fixture' ? null : (await credentials()).openai ?? null;
    const asOf = i.as_of ? new Date(i.as_of) : null;
    if (asOf && Number.isNaN(asOf.getTime())) return { error: 'as_of 날짜를 읽을 수 없습니다.' };
    const hits = await traceSpan('retrieval', 'knowledge_search', i, () =>
      searchKnowledge({ query: i.query, asOf, kinds: i.kinds, symbol: i.symbol ?? null, limit: i.limit, ownerLinks:ctx.owner&&ctx.ownerChat }, key));
    return hits.length ? { hits } : { hits: [], note: '찾은 조각이 없습니다. 다른 말로 다시 찾거나 다른 도구를 쓰세요.' };
  },
};
const statusTool: AxTool<Record<string, never>> = {
  name: 'knowledge_status',
  description: '지식 저장소 상태: 종류별 글·조각 수, 임베딩된 조각 수, 의미 검색(pgvector) 가능 여부, 마지막 색인 시각.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => await knowledgeStatus(),
};
registerTools(searchTool, statusTool);
