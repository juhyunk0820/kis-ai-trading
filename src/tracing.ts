// AI 호출 트레이스(LLMOps 1단계: 기록). 한 번의 일 = 트레이스 하나, 그 안의 모델 호출(ai_calls)과 도구·검색 단계(ai_spans).
// AsyncLocalStorage로 지금 트레이스를 이어 받으므로 호출하는 쪽은 withTrace로 감싸기만 한다.
// 감싸지 않은 모델 호출은 그 작업 이름으로 트레이스가 하나 생긴다(src/model.ts routing.trace).
// 본문(요청·응답)은 비밀번호·키·계좌 같은 칸을 가리고 256KB까지만 남긴다. 90일 뒤 R2로 옮긴다(registerArchiver).
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { db } from './db.ts';
import { mode } from './config.ts';
import type { ModelCallRecord } from './model.ts';
import { registerArchiver, type Store } from './backup.ts';
import { recordEvent } from './events.ts';
import { AxActionError, registerActions, registerTools, type AxAction, type AxTool } from './ax-registry.ts';

type Trace = { id: string; name: string };
const current = new AsyncLocalStorage<Trace>();
export const currentTrace = () => current.getStore() ?? null;
const newId = () => 'tr_' + randomBytes(16).toString('hex');

/** Runs fn as one trace. Nested calls join the outer trace. Recording problems never break the work. */
export async function withTrace<T>(name: string, fn: () => Promise<T>, opts: { subject?: string | null; meta?: Record<string, unknown> } = {}): Promise<T> {
  if (current.getStore()) return fn();
  const trace = { id: newId(), name: name.slice(0, 80) };
  await db.query('INSERT INTO ai_traces(id,name,subject,meta) VALUES($1,$2,$3,$4)',
    [trace.id, trace.name, opts.subject?.slice(0, 120) ?? null, JSON.stringify(opts.meta ?? {})]).catch(() => {});
  let ok = false, error: string | null = null;
  try {
    const out = await current.run(trace, fn);
    ok = true;
    return out;
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 300) : '오류';
    throw e;
  } finally {
    // A trace in which no model call or step happened (synthetic account, early return) is not kept.
    await db.query(`WITH gone AS (DELETE FROM ai_traces WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM ai_calls WHERE trace_id=$1)
        AND NOT EXISTS(SELECT 1 FROM ai_spans WHERE trace_id=$1) RETURNING 1)
      UPDATE ai_traces SET ended_at=now(),ok=$2,error=$3 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM gone)`, [trace.id, ok, error]).catch(() => {});
  }
}

const maxInput = 4000;
/** Records one tool / retrieval / MCP step of the current trace (no trace → nothing recorded). */
export async function traceSpan<T>(kind: 'tool' | 'retrieval' | 'mcp', name: string, input: unknown, fn: () => Promise<T>,
  size: (out: T) => number = (out) => (typeof out === 'string' ? out.length : JSON.stringify(out ?? null).length)): Promise<T> {
  const trace = current.getStore();
  if (!trace) return fn();
  const started = Date.now();
  let ok = false, bytes: number | null = null, error: string | null = null;
  try {
    const out = await fn();
    ok = true;
    try { bytes = size(out); } catch { bytes = null; }
    return out;
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 300) : '오류';
    throw e;
  } finally {
    let saved = JSON.stringify(redact(input) ?? null);
    if (saved.length > maxInput) saved = JSON.stringify({ truncated: true, preview: saved.slice(0, maxInput) });
    await db.query('INSERT INTO ai_spans(trace_id,kind,name,ms,ok,input,output_bytes,error) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [trace.id, kind, name.slice(0, 80), Date.now() - started, ok, saved, bytes, error]).catch(() => {});
  }
}

// Field names whose values never reach the trace store.
const secretKey = /^(password|pin|passcode|api_?key|apikey|secret|secret_?access_?key|app_?key|app_?secret|authorization|access_?token|refresh_?token|token|account_?no|account_?number|cano|acnt_prdt_cd)$/i;
/** Hides secrets and encrypted reasoning; parses JSON-in-string inputs so their fields are checked too. */
export function redact(v: unknown, depth = 0): unknown {
  if (depth > 12) return '[깊음]';
  if (typeof v === 'string') {
    const t = v.trimStart();
    if ((t.startsWith('{') || t.startsWith('[')) && v.length < 2_000_000) {
      try { return redact(JSON.parse(v), depth + 1); } catch { /* plain text */ }
    }
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (secretKey.test(k)) out[k] = '[가림]';
      else if (k === 'encrypted_content') out[k] = '[암호화된 추론 생략]';
      else out[k] = redact(x, depth + 1);
    }
    return out;
  }
  return v;
}
const maxPayload = 256 * 1024;
/** Redacted JSON within 256KB of UTF-8; larger bodies keep a preview that fits, with their full size. */
function bounded(v: unknown) {
  const text = JSON.stringify(redact(v) ?? null);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxPayload) return { json: text, bytes };
  let preview = Buffer.from(text, 'utf8').subarray(0, maxPayload - 1024).toString('utf8').replace(/\uFFFD$/, '');
  let json = JSON.stringify({ truncated: true, bytes, preview });
  while (Buffer.byteLength(json, 'utf8') > maxPayload) { preview = preview.slice(0, Math.floor(preview.length * 0.9)); json = JSON.stringify({ truncated: true, bytes, preview }); }
  return { json, bytes };
}

type Price = { input: number; cached: number; output: number };
let prices: { at: number; map: Map<string, Price> } | null = null;
async function priceOf(model: string): Promise<Price | null> {
  if (!prices || Date.now() - prices.at > 60_000) {
    const { rows } = await db.query('SELECT model,input_per_m::float8 AS i,cached_per_m::float8 AS c,output_per_m::float8 AS o FROM ai_prices');
    prices = { at: Date.now(), map: new Map(rows.map((r) => [r.model, { input: r.i, cached: r.c, output: r.o }])) };
  }
  // Exact name, else the longest registered prefix (e.g. a dated snapshot of a registered model).
  const exact = prices.map.get(model);
  if (exact) return exact;
  const prefix = [...prices.map.keys()].filter((m) => model.startsWith(m)).sort((a, b) => b.length - a.length)[0];
  return prefix ? prices.map.get(prefix)! : null;
}
/** USD for one call: uncached input, cached input and output (reasoning included) at the model's per-1M prices. */
export function costUsd(p: Price, inputTokens = 0, cachedTokens = 0, outputTokens = 0) {
  return Math.round(((inputTokens - cachedTokens) * p.input + cachedTokens * p.cached + outputTokens * p.output) / 1e6 * 1e6) / 1e6;
}

/** Saves one model call (used by the role registry's recorder): metadata, cost when priced, redacted bodies. */
const seenPrompts = new Map<string, number>();
/** Registers the prompt version on first use (and refreshes last_seen at most every 10 minutes). Returns its id. */
async function promptVersion(task: string, p: ModelCallRecord['prompt']): Promise<string | null> {
  if (!p || !/^[a-z_]+$/.test(task)) return null;
  const id = task + '@' + p.hash;
  if ((seenPrompts.get(id) ?? 0) > Date.now()) return id;
  await db.query(`INSERT INTO prompt_versions(id,task,hash,instructions,schema,tools) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(id) DO UPDATE SET last_seen=now()`, [id, task, p.hash, p.instructions.slice(0, 100_000), JSON.stringify(p.schema ?? null), p.tools]);
  seenPrompts.set(id, Date.now() + 10 * 60_000);
  return id;
}
export async function recordCall(role: string, r: ModelCallRecord, promptVersionId: string | null = null) {
  const promptVersion_ = promptVersionId ?? await promptVersion(r.task, r.prompt).catch(() => null);
  const price = r.inputTokens != null ? await priceOf(r.model).catch(() => null) : null;
  const cost = price ? costUsd(price, r.inputTokens ?? 0, r.cachedTokens ?? 0, r.outputTokens ?? 0) : null;
  const { rows: [row] } = await db.query(`INSERT INTO ai_calls(role,task,model,ms,ok,error,input_tokens,output_tokens,trace_id,cached_tokens,reasoning_tokens,cost_usd,prompt_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [role, r.task, r.model, r.ms, r.ok, r.error ?? null, r.inputTokens ?? null, r.outputTokens ?? null, currentTrace()?.id ?? null,
      r.cachedTokens ?? null, r.reasoningTokens ?? null, cost, promptVersion_]);
  if (r.request !== undefined || r.response !== undefined) {
    const req = bounded(r.request ?? null), res = bounded(r.response ?? null);
    await db.query('INSERT INTO ai_payloads(call_id,request,response,bytes) VALUES($1,$2,$3,$4)', [row.id, req.json, res.json, req.bytes + res.bytes]);
  }
  return row.id as string;
}

export class PriceError extends Error {}
export async function setPrice(model: unknown, input: unknown, cached: unknown, output: unknown) {
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1_000_000;
  if (typeof model !== 'string' || !/^[A-Za-z0-9._:-]{1,64}$/.test(model)) throw new PriceError('모델 이름은 영문·숫자·.-_: 64자 이내입니다.');
  if (input === null) {
    await db.query('DELETE FROM ai_prices WHERE model=$1', [model]);
  } else {
    if (!num(input) || !num(cached) || !num(output)) throw new PriceError('단가는 0 이상의 숫자(100만 토큰당 USD)입니다.');
    await db.query(`INSERT INTO ai_prices(model,input_per_m,cached_per_m,output_per_m) VALUES($1,$2,$3,$4)
      ON CONFLICT(model) DO UPDATE SET input_per_m=$2,cached_per_m=$3,output_per_m=$4,updated_at=now()`, [model, input, cached, output]);
  }
  prices = null;
}
export async function listPrices() {
  return (await db.query('SELECT model,input_per_m::float8 AS "inputPerM",cached_per_m::float8 AS "cachedPerM",output_per_m::float8 AS "outputPerM",updated_at AS "updatedAt" FROM ai_prices ORDER BY model')).rows;
}

export type TraceQuery = { limit?: number; before?: string | null; name?: string | null; failed?: boolean; role?: string | null };
/** Newest traces with their calls rolled up: models, tokens, cost (null when any call is unpriced), tool steps. */
export async function listTraces(q: TraceQuery = {}) {
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 30), 1), 100);
  const { rows } = await db.query(`SELECT t.id,t.name,t.subject,t.started_at AS "startedAt",t.ended_at AS "endedAt",t.ok,t.error,
      coalesce(c.calls,0)::int AS calls,coalesce(c.errors,0)::int AS errors,c.models,c.roles,coalesce(c.input,0)::int AS "inputTokens",
      coalesce(c.output,0)::int AS "outputTokens",c.cost::float8 AS "costUsd",coalesce(s.steps,0)::int AS steps,
      extract(epoch FROM (coalesce(t.ended_at,now())-t.started_at))*1000 AS ms
    FROM ai_traces t
    LEFT JOIN LATERAL (SELECT count(*) AS calls,count(*) FILTER (WHERE NOT ok) AS errors,array_agg(DISTINCT model) AS models,array_agg(DISTINCT role) AS roles,
      sum(input_tokens) AS input,sum(output_tokens) AS output,CASE WHEN bool_and(cost_usd IS NOT NULL) THEN sum(cost_usd) END AS cost
      FROM ai_calls WHERE trace_id=t.id) c ON true
    LEFT JOIN LATERAL (SELECT count(*) AS steps FROM ai_spans WHERE trace_id=t.id) s ON true
    WHERE ($1::timestamptz IS NULL OR t.started_at < $1) AND ($2::text IS NULL OR t.name LIKE $2 || '%')
      AND (NOT $3 OR t.ok IS FALSE OR c.errors > 0) AND ($4::text IS NULL OR $4 = ANY(c.roles))
    ORDER BY t.started_at DESC LIMIT $5`, [q.before ?? null, q.name ?? null, q.failed ?? false, q.role ?? null, limit]);
  return rows.map((r) => ({ ...r, ms: Math.round(Number(r.ms)) }));
}
/** One trace with its calls, steps and (unless archived) bodies. Owner only. */
export async function readTrace(id: string, store: Store | null = null) {
  if (!/^tr_[0-9a-f]{32}$/.test(id)) return null;
  const { rows: [trace] } = await db.query(`SELECT id,name,subject,started_at AS "startedAt",ended_at AS "endedAt",ok,error,meta FROM ai_traces WHERE id=$1`, [id]);
  if (!trace) return null;
  const { rows: calls } = await db.query(`SELECT c.id::text,c.at,c.role,c.task,c.model,c.ms,c.ok,c.error,c.input_tokens AS "inputTokens",c.output_tokens AS "outputTokens",
      c.cached_tokens AS "cachedTokens",c.reasoning_tokens AS "reasoningTokens",c.cost_usd::float8 AS "costUsd",c.prompt_version AS "promptVersion",
      p.request,p.response,p.archived_key AS "archivedKey",p.purged_at AS "purgedAt"
    FROM ai_calls c LEFT JOIN ai_payloads p ON p.call_id=c.id WHERE c.trace_id=$1 ORDER BY c.id`, [id]);
  for (const c of calls) if (!c.request && c.archivedKey && store) {
    const raw = await store.get(c.archivedKey).catch(() => null);
    if (raw) Object.assign(c, JSON.parse(gunzipSync(raw).toString('utf8')));
  }
  const { rows: spans } = await db.query(`SELECT id::text,at,kind,name,ms,ok,input,output_bytes AS "outputBytes",error FROM ai_spans WHERE trace_id=$1 ORDER BY id`, [id]);
  return { ...trace, calls, spans };
}

/** Daily totals for the owner: calls, errors, tokens, cost by role over the last `days` Seoul days. */
export async function usageByDay(days = 14) {
  return (await db.query(`SELECT (at AT TIME ZONE 'Asia/Seoul')::date::text AS day,role,count(*)::int AS calls,count(*) FILTER (WHERE NOT ok)::int AS errors,
      coalesce(sum(input_tokens),0)::int AS "inputTokens",coalesce(sum(output_tokens),0)::int AS "outputTokens",sum(cost_usd)::float8 AS "costUsd",
      count(*) FILTER (WHERE cost_usd IS NULL AND input_tokens IS NOT NULL)::int AS unpriced
    FROM ai_calls WHERE at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Seoul') - make_interval(days => $1 - 1)) AT TIME ZONE 'Asia/Seoul'
    GROUP BY 1,2 ORDER BY 1 DESC,2`, [Math.min(Math.max(days, 1), 90)])).rows;
}

export const archiveAfterDays = 90, purgeAfterDays = 180;
/**
 * Bodies older than 90 days move to the store as one gzip object per call (<mode>/ai-payloads/<YYYY-MM>/<id>.json.gz) and
 * leave the database; without a store, bodies older than 180 days are dropped. Metadata (ai_calls) always stays.
 */
export async function moveOldPayloads(store: Store | null, now = new Date(), batch = 200) {
  if (!store) {
    const { rowCount } = await db.query(`UPDATE ai_payloads SET request=NULL,response=NULL,purged_at=now()
      WHERE request IS NOT NULL AND at < $1::timestamptz - make_interval(days => $2)`, [now.toISOString(), purgeAfterDays]);
    return { archived: 0, purged: rowCount ?? 0 };
  }
  const { rows } = await db.query(`SELECT call_id::text AS id,at,request,response FROM ai_payloads
    WHERE request IS NOT NULL AND at < $1::timestamptz - make_interval(days => $2) ORDER BY at LIMIT $3`, [now.toISOString(), archiveAfterDays, batch]);
  let bytes = 0;
  for (const r of rows) {
    const key = `${mode}/ai-payloads/${new Date(r.at).toISOString().slice(0, 7)}/${r.id}.json.gz`;
    const gz = gzipSync(JSON.stringify({ request: r.request, response: r.response }));
    await store.put(key, gz, 'application/gzip');
    await db.query('UPDATE ai_payloads SET request=NULL,response=NULL,archived_key=$2 WHERE call_id=$1', [r.id, key]);
    bytes += gz.length;
  }
  if (rows.length) await recordEvent({ kind: 'storage.archived', title: `AI 호출 본문 ${rows.length}건을 외부 저장소로 옮김`, severity: 'info',
    body: `${archiveAfterDays}일 지난 요청·응답 본문을 R2로 옮겼습니다(${(bytes / 1024).toFixed(0)}KB). 기록 목록과 토큰·비용은 그대로 남습니다.`,
    data: { calls: rows.length, bytes }, dedupe: 'payload-archive:' + now.toISOString().slice(0, 13) });
  return { archived: rows.length, purged: 0 };
}
registerArchiver('ai-payloads', moveOldPayloads);

/**
 * Prompt versions of a task (or all), newest first, with how each did: calls, failures, average tokens, time and cost.
 * (Linking pre-open versions to the scored outcome of their picks is the evaluation step, not done here.)
 */
export async function promptVersions(task: string | null = null, limit = 20) {
  const { rows } = await db.query(`SELECT v.id,v.task,v.hash,v.first_seen AS "firstSeen",v.last_seen AS "lastSeen",v.tools,v.note,
      length(v.instructions)::int AS "instructionChars",
      count(c.id)::int AS calls,count(c.id) FILTER (WHERE NOT c.ok)::int AS errors,
      round(avg(c.input_tokens))::int AS "avgInputTokens",round(avg(c.output_tokens))::int AS "avgOutputTokens",
      round(avg(c.ms))::int AS "avgMs",sum(c.cost_usd)::float8 AS "costUsd"
    FROM prompt_versions v LEFT JOIN ai_calls c ON c.prompt_version=v.id
    WHERE $1::text IS NULL OR v.task=$1 GROUP BY v.id ORDER BY v.first_seen DESC LIMIT $2`, [task, Math.min(Math.max(limit, 1), 100)]);
  return rows;
}
export async function readPromptVersion(id: string) {
  if (!/^[a-z_]+@[0-9a-f]{12}$/.test(id)) return null;
  return (await db.query(`SELECT id,task,hash,instructions,schema,tools,first_seen AS "firstSeen",last_seen AS "lastSeen",note FROM prompt_versions WHERE id=$1`, [id])).rows[0] ?? null;
}

const promptsTool: AxTool<{ task?: string; limit?: number }> = {
  name: 'ai_prompt_versions',
  description: 'AI 작업(task)별 프롬프트 버전 목록입니다. 지시문·출력 형식·도구가 바뀔 때마다 새 버전이 생기고, 버전마다 호출 수·실패 수·평균 토큰·시간·비용이 있습니다. "프롬프트 바꾼 뒤 나빠졌어?", "장전 판단 지시문 언제 바뀌었어?"에 씁니다. 작업 이름 예: session_candidates(장전 판단), ax_answer(AX 대화), portfolio_report(보고서), weekly_review.',
  input: {
    type: 'object',
    properties: {
      task: { type: 'string', maxLength: 40, pattern: '^[a-z_]+$', description: '작업 이름. 생략하면 전부' },
      limit: { type: 'integer', minimum: 1, maximum: 30, description: '최대 건수' },
    },
    additionalProperties: false,
  },
  ownerOnly: true,
  run: async (i) => await promptVersions(i.task ?? null, i.limit ?? 10),
};
const tracesTool: AxTool<{ failed_only?: boolean; name?: string; limit?: number }> = {
  name: 'ai_traces_recent',
  description: 'AI 호출 기록(트레이스)을 최신순으로 돌려줍니다. 한 건 = AX 대화 한 차례, 장전 판단 한 번, 보고서 한 편이고, 모델·토큰·비용(단가 등록 시)·도구 단계 수·실패 여부가 있습니다. "AI가 왜 실패했어?", "어제 장전 판단 얼마 들었어?"에 씁니다.',
  input: {
    type: 'object',
    properties: {
      failed_only: { type: 'boolean', description: 'true면 실패한 것만' },
      name: { type: 'string', maxLength: 40, pattern: '^[a-z._]+$', description: '이름 앞부분. 예: ax.chat, preopen.plan, report' },
      limit: { type: 'integer', minimum: 1, maximum: 30, description: '최대 건수' },
    },
    additionalProperties: false,
  },
  ownerOnly: true,
  run: async (i) => await listTraces({ failed: i.failed_only, name: i.name ?? null, limit: i.limit ?? 10 }),
};
const usageTool: AxTool<{ days?: number }> = {
  name: 'ai_usage_daily',
  description: '날짜(한국)·담당 AI별 호출 수, 오류 수, 입력·출력 토큰, 비용(USD, 단가가 등록된 모델만)을 돌려줍니다. unpriced는 단가가 없어 비용에 빠진 호출 수입니다.',
  input: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90, description: '최근 며칠' } }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => ({ days: await usageByDay(i.days ?? 7), prices: await listPrices() }),
};
const priceSet: AxAction<{ model: string; input_per_m?: number; cached_per_m?: number; output_per_m?: number; remove?: boolean }> = {
  name: 'ai_price_set',
  description: '모델 단가(100만 토큰당 USD: 입력, 캐시 입력, 출력)를 등록·변경·삭제하는 카드입니다. 비용 계산에만 쓰이고 호출에는 영향이 없습니다. 단가는 오너가 알려 준 값만 씁니다.',
  input: {
    type: 'object',
    properties: {
      model: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9._:-]{1,64}$', description: '모델 이름(앞부분이 같으면 날짜 붙은 버전에도 적용)' },
      input_per_m: { type: 'number', minimum: 0, maximum: 10000 },
      cached_per_m: { type: 'number', minimum: 0, maximum: 10000 },
      output_per_m: { type: 'number', minimum: 0, maximum: 10000 },
      remove: { type: 'boolean', description: 'true면 단가 삭제' },
    },
    required: ['model'],
    additionalProperties: false,
  },
  moneyMoving: false,
  draft: async (i) => {
    if (i.remove) return { title: i.model + ' 단가 삭제', description: '이 모델의 비용은 앞으로 "단가 미등록"으로 보입니다. 지난 기록의 비용은 그대로입니다.', confirmLabel: '승인 · 단가 삭제' };
    if (i.input_per_m == null || i.output_per_m == null) return '입력·출력 단가(100만 토큰당 USD)를 알려 주세요.';
    return {
      title: i.model + ' 단가 등록',
      description: '100만 토큰당 입력 $' + i.input_per_m + ' · 캐시 입력 $' + (i.cached_per_m ?? i.input_per_m) + ' · 출력 $' + i.output_per_m +
        '\n다음 호출부터 비용을 계산합니다. 지난 기록은 바꾸지 않습니다.',
      confirmLabel: '승인 · 단가 저장',
    };
  },
  execute: async (i) => {
    try {
      if (i.remove) await setPrice(i.model, null, null, null);
      else await setPrice(i.model, i.input_per_m, i.cached_per_m ?? i.input_per_m, i.output_per_m);
    } catch (e) {
      if (e instanceof PriceError) throw new AxActionError(e.message);
      throw e;
    }
    return i.remove ? '단가를 지웠습니다.' : '단가를 저장했습니다. 다음 호출부터 비용이 계산됩니다.';
  },
};
registerTools(tracesTool, usageTool, promptsTool);
registerActions(priceSet);
