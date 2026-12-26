import { createHash } from 'node:crypto';
export type ModelKey = { apiKey: string; model: string };
type Schema = Record<string, unknown>;
export const objectSchema = (properties: Schema) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const textField = { type: 'string' };
export class ModelRequestError extends Error {
  readonly retrySeconds: number;
  readonly upstreamStatus: number;
  constructor(status: number, code: unknown) {
    const quota = code === 'credit_balance_exhausted' || code === 'insufficient_quota';
    const message = quota ? 'OpenAI API 크레딧 대기'
      : status === 401 || status === 403 ? 'OpenAI 키 또는 권한 확인 필요'
      : status === 404 ? 'OpenAI 모델 접근 확인 필요' : 'OpenAI 응답 오류 (' + status + ')';
    super(message);
    this.upstreamStatus = status;
    this.retrySeconds = quota || [401, 403, 404].includes(status) ? 900 : 60;
  }
}
/** One model request, as the role registry (src/ai-roles.ts) records it. */
export type ModelCallRecord = {
  task: string; model: string; ms: number; ok: boolean; error?: string; inputTokens?: number; outputTokens?: number;
  cachedTokens?: number; reasoningTokens?: number;
  /** The request body as sent (no key) and the response, for the trace store. The recorder redacts before saving. */
  request?: unknown; response?: unknown;
  /** The prompt as a version: hash of instructions + output schema + tool names. Same text → same version. */
  prompt?: PromptFingerprint;
};
export type PromptFingerprint = { hash: string; instructions: string; schema: unknown; tools: string[] };
/** Version of what the app asks: instructions, output schema and the tools offered (not the per-call input). */
export function promptFingerprint(body: Record<string, unknown>): PromptFingerprint {
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  const schema = (body.text as { format?: { schema?: unknown } } | undefined)?.format?.schema ?? null;
  const tools = Array.isArray(body.tools) ? (body.tools as { name?: string }[]).map((t) => String(t.name)).sort() : [];
  const hash = createHash('sha256').update(JSON.stringify([instructions, schema, tools])).digest('hex').slice(0, 12);
  return { hash, instructions, schema, tools };
}
/**
 * How tasks map to models. The role registry installs this in the server: each task (the schema name) belongs to a role,
 * and the owner may set a model per role. Without it (tests, scripts) the registered key's model is used and nothing is recorded.
 */
export type ModelRouting = {
  model(task: string, fallback: string): Promise<string>;
  record(r: ModelCallRecord): Promise<string | void>;
  /** Runs one call inside a trace: the caller's trace if there is one, else a new trace named after the task. */
  trace?<T>(task: string, run: () => Promise<T>): Promise<T>;
};
let routing: ModelRouting | null = null;
export function setModelRouting(r: ModelRouting | null) { routing = r; }

function respond(key: ModelKey, task: string, body: Record<string, unknown>, fetcher: typeof fetch) {
  const run = () => respondOnce(key, task, body, fetcher);
  return routing?.trace ? routing.trace(task, run) : run();
}
async function respondOnce(key: ModelKey, task: string, body: Record<string, unknown>, fetcher: typeof fetch) {
  const model = routing ? await routing.model(task, key.model).catch(() => key.model) : key.model;
  const started = Date.now();
  let response: unknown = null;
  const prompt = promptFingerprint(body);
  const record = (r: Omit<ModelCallRecord, 'task' | 'model' | 'ms'>) =>
    routing?.record({ task, model, ms: Date.now() - started, prompt, ...r }).catch(() => {});
  try {
    const result = await fetcher('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(75_000),
      headers: { Authorization: 'Bearer ' + key.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, store: false, ...body }),
    });
    if (!result.ok) {
      const error = await result.json().catch(() => null);
      response = error;
      throw new ModelRequestError(result.status, error?.error?.code);
    }
    const r = await result.json();
    response = r;
    if (r.status !== 'completed' || !Array.isArray(r.output)) throw Error('완료된 모델 결과가 없습니다.');
    const respondedAt = new Date().toISOString();
    const callId = await record({ ok: true, inputTokens: r.usage?.input_tokens, outputTokens: r.usage?.output_tokens,
      cachedTokens: r.usage?.input_tokens_details?.cached_tokens, reasoningTokens: r.usage?.output_tokens_details?.reasoning_tokens,
      request: { model, ...body }, response: r });
    return {
      output: r.output as { type: string; [k: string]: unknown }[],
      call: {
        callId: typeof callId === 'string' ? callId : null,
        model,
        resolvedModel: typeof r.model === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(r.model) ? r.model : null,
        promptHash: prompt.hash, promptVersion: task + '@' + prompt.hash,
        requestedAt: new Date(started).toISOString(), respondedAt,
      },
    };
  } catch (e) {
    await record({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : '오류', request: { model, ...body }, response });
    throw e;
  }
}
function outputJson(output: { type: string; [k: string]: unknown }[]) {
  const t = output
    .filter((v) => v.type === 'message')
    .flatMap((v) => v.content as { type: string; text?: string }[])
    .filter((v) => v.type === 'output_text')
    .map((v) => v.text)
    .join('');
  if (!t) throw Error('모델 답변 대기');
  return JSON.parse(t);
}
export async function askModel(
  key: ModelKey,
  name: string,
  schema: Schema,
  instructions: string,
  input: unknown,
  fetcher: typeof fetch = fetch,
) {
  return (await askModelWithReceipt(key, name, schema, instructions, input, fetcher)).response;
}

/** The receipt belongs to this response, even if the role's model changes during the request. */
export async function askModelWithReceipt(
  key: ModelKey, name: string, schema: Schema, instructions: string, input: unknown, fetcher: typeof fetch = fetch,
) {
  const { output, call } = await respond(key, name, {
    instructions,
    input: JSON.stringify(input),
    text: { format: { type: 'json_schema', name, strict: true, schema } },
  }, fetcher);
  return { response: outputJson(output), call };
}

export type ModelTool = { name: string; description: string; parameters: unknown };
export type ModelToolCall = { name: string; arguments: string; callId: string };
/**
 * askModel with function tools: the model may call tools for up to maxRounds rounds, then must answer in the schema.
 * Requests are stateless (store false), so each round sends the whole exchange back, reasoning items included
 * (encrypted, so the model keeps its reasoning between tool calls).
 */
export async function askModelWithTools(
  key: ModelKey,
  name: string,
  schema: Schema,
  instructions: string,
  input: unknown,
  tools: ModelTool[],
  call: (c: ModelToolCall) => Promise<string>,
  { maxRounds = 5, fetcher = fetch }: { maxRounds?: number; fetcher?: typeof fetch } = {},
) {
  const items: unknown[] = [{ role: 'user', content: JSON.stringify(input) }];
  const fnTools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }));
  let include: string[] | undefined = ['reasoning.encrypted_content'];
  for (let round = 0; ; round++) {
    const body = {
      instructions,
      input: items,
      ...(fnTools.length ? { tools: fnTools, tool_choice: round >= maxRounds ? 'none' : 'auto' } : {}),
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    };
    let output;
    try {
      output = (await respond(key, name, include ? { ...body, include } : body, fetcher)).output;
    } catch (e) {
      // A model without reasoning may refuse the reasoning include: ask once more without it.
      if (!(e instanceof ModelRequestError && e.upstreamStatus === 400 && include && round === 0)) throw e;
      include = undefined;
      output = (await respond(key, name, body, fetcher)).output;
    }
    const calls = output.filter((v) => v.type === 'function_call');
    if (!calls.length || round >= maxRounds) return outputJson(output);
    items.push(...output);
    for (const c of calls) {
      const result = await call({ name: String(c.name), arguments: String(c.arguments ?? '{}'), callId: String(c.call_id) });
      items.push({ type: 'function_call_output', call_id: c.call_id, output: result });
    }
  }
}

export const embeddingModel = 'text-embedding-3-small';
export const embeddingDims = 1536;
/** Embeddings for the knowledge store (src/knowledge.ts). Same key and recorder as answers; bodies are not stored. */
export function embedTexts(key: ModelKey, task: string, texts: string[], fetcher: typeof fetch = fetch): Promise<number[][]> {
  const run = async () => {
    const started = Date.now();
    const record = (r: Omit<ModelCallRecord, 'task' | 'model' | 'ms'>) =>
      routing?.record({ task, model: embeddingModel, ms: Date.now() - started, ...r }).catch(() => {});
    try {
      const result = await fetcher('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
        headers: { Authorization: 'Bearer ' + key.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: embeddingModel, input: texts, dimensions: embeddingDims }),
      });
      if (!result.ok) {
        const error = await result.json().catch(() => null);
        throw new ModelRequestError(result.status, error?.error?.code);
      }
      const r = await result.json();
      const data = Array.isArray(r.data) ? [...r.data].sort((a, b) => a.index - b.index) : [];
      if (data.length !== texts.length || data.some((d) => !Array.isArray(d.embedding) || d.embedding.length !== embeddingDims))
        throw Error('임베딩 결과 형식이 올바르지 않습니다.');
      await record({ ok: true, inputTokens: r.usage?.prompt_tokens ?? r.usage?.total_tokens, outputTokens: 0 });
      return data.map((d) => d.embedding as number[]);
    } catch (e) {
      await record({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : '오류' });
      throw e;
    }
  };
  return routing?.trace ? routing.trace(task, run) : run();
}
