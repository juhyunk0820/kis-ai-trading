import { createHash, randomUUID } from 'node:crypto';
export type ModelKey = {
  apiKey: string; model: string;
  experiment?: { id:string; model:string; maxOutputTokens:number };
};
export type SendRequest = {
  task:string; model:string; requestId:string; inputUpper:number; outputUpper:number; experimentId?:string;
};
export type SendUsage = {inputTokens:number;outputTokens:number;cachedTokens?:number};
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
  beforeSend?(request:SendRequest):Promise<void | {uncapped:true}>;
  settle?(requestId:string, usage:SendUsage|null):Promise<void>;
  record(r: ModelCallRecord): Promise<string | void>;
  /** Runs one call inside a trace: the caller's trace if there is one, else a new trace named after the task. */
  trace?<T>(task: string, run: () => Promise<T>): Promise<T>;
};
let routing: ModelRouting | null = null;
export function setModelRouting(r: ModelRouting | null) { routing = r; }

// Pin a model and its accounting hooks once per turn. No silent fallback when
// the registry is installed but the managed configuration cannot be read.
async function selectRoute(key:ModelKey, task:string, embedding=false) {
  const registry=routing;
  const experiment=key.experiment;
  if (experiment!==undefined && (!experiment || !registry?.beforeSend || !registry.settle ||
      !experiment.id?.trim() || !experiment.model?.trim() || !Number.isSafeInteger(experiment.maxOutputTokens) ||
      experiment.maxOutputTokens<=0 || (embedding && experiment.model!==embeddingModel)))
    throw Error('실험 모델 또는 비용 승인 정보가 없습니다.');
  if (!!registry?.beforeSend !== !!registry?.settle) throw Error('비용 관리 설정을 확인하세요.');
  const model=embedding ? embeddingModel : experiment ? experiment.model :
    registry ? await registry.model(task,key.model) : key.model;
  if (!model?.trim()) throw Error('모델 설정을 확인하세요.');
  return {registry,task,model,experimentId:experiment?.id,embedding,
    outputUpper:embedding ? 0 : experiment?.maxOutputTokens ?? 16384};
}
type Route=Awaited<ReturnType<typeof selectRoute>>;

function measuredUsage(data:unknown,embedding:boolean):SendUsage|null {
  const usage=(data as {usage?:Record<string,unknown>}|null)?.usage;
  if (!usage) return null;
  const inputTokens=embedding ? usage.prompt_tokens ?? usage.total_tokens : usage.input_tokens;
  const outputTokens=embedding ? 0 : usage.output_tokens;
  const cachedTokens=(usage.input_tokens_details as {cached_tokens?:unknown}|undefined)?.cached_tokens;
  const count=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=0;
  if (!count(inputTokens)||!count(outputTokens)||
      (cachedTokens!==undefined&&(!count(cachedTokens)||cachedTokens>inputTokens))) return null;
  return {inputTokens,outputTokens,...(cachedTokens===undefined?{}:{cachedTokens})};
}

// Reserve against the serialized request, including accumulated tool results,
// with padding for protocol framing. Each physical HTTP attempt has its own ID.
type Attempt = { sent?:Record<string,unknown>; response?:unknown };
async function transmit(route:Route, key:ModelKey, body:Record<string,unknown>, fetcher:typeof fetch, attempt:Attempt) {
  const {registry,task,model,embedding,experimentId,outputUpper}=route;
  const requestId=randomUUID();
  const limited=embedding?body:{...body,max_output_tokens:outputUpper};
  const serialized=JSON.stringify(limited);
  const decision=await registry?.beforeSend?.({requestId,task,model,experimentId,
    inputUpper:Buffer.byteLength(serialized,'utf8')+1024,outputUpper});
  const reserved=!!registry?.beforeSend && !decision?.uncapped;
  if(experimentId&&!reserved)throw Error('한도가 지정되지 않은 실험은 실행할 수 없습니다.');
  let usage:SendUsage|null=null;
  let completed=false;
  try {
    attempt.sent=reserved?limited:body;
    const result=await fetcher('https://api.openai.com/v1/'+(embedding?'embeddings':'responses'), {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(embedding?60_000:75_000),
      headers:{Authorization:'Bearer '+key.apiKey,'Content-Type':'application/json'},
      body:reserved?serialized:JSON.stringify(body),
    });
    const data=await result.json().catch(()=>null);
    attempt.response=data;
    usage=measuredUsage(data,embedding);
    if(!result.ok)throw new ModelRequestError(result.status,data?.error?.code);
    if(!data)throw Error('모델 응답 형식을 확인하세요.');
    completed=true;
    return data;
  } finally {
    if(reserved) {
      try { await registry!.settle!(requestId,usage); }
      catch {
        // Leave the reservation pending. Never repeat a successful response
        // or retry a 400 without a confirmed accounting transition.
        console.warn('AI 비용 정산 대기');
        if(!completed)throw Error('AI 비용 정산 대기 · 재전송 중지');
      }
    }
  }
}

// PostgreSQL jsonb does not retain insertion order. Arrays must retain theirs.
export function replayHash(input:unknown){
  const normalized=JSON.stringify(input,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  return createHash('sha256').update(normalized).digest('hex');
}

function respond(route: Route, key: ModelKey, body: Record<string, unknown>, fetcher: typeof fetch) {
  const run = () => respondOnce(route, key, body, fetcher);
  return !route.experimentId && route.registry?.trace ? route.registry.trace(route.task, run) : run();
}
async function respondOnce(route: Route, key: ModelKey, body: Record<string, unknown>, fetcher: typeof fetch) {
  const {task,model}=route;
  const started = Date.now();
  const attempt:Attempt={};
  const prompt = promptFingerprint(body);
  const record = (r: Omit<ModelCallRecord, 'task' | 'model' | 'ms'>) =>
    route.experimentId ? undefined : route.registry?.record({ task, model, ms: Date.now() - started, prompt, ...r }).catch(() => {});
  try {
    const r=await transmit(route,key,{model,store:false,...body},fetcher,attempt);
    if (r.status !== 'completed' || !Array.isArray(r.output)) throw Error('완료된 모델 결과가 없습니다.');
    const respondedAt = new Date().toISOString();
    const callId = await record({ ok: true, inputTokens: r.usage?.input_tokens, outputTokens: r.usage?.output_tokens,
      cachedTokens: r.usage?.input_tokens_details?.cached_tokens, reasoningTokens: r.usage?.output_tokens_details?.reasoning_tokens,
      request: attempt.sent, response: r });
    return {
      output: r.output as { type: string; [k: string]: unknown }[],
      call: {
        callId: typeof callId === 'string' ? callId : null,
        model,
        resolvedModel: typeof r.model === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(r.model) ? r.model : null,
        promptHash: prompt.hash, promptVersion: task + '@' + prompt.hash,
        ...(task==='session_candidates'&&typeof body.input==='string'?{inputHash:replayHash(JSON.parse(body.input))}:{}),
        requestedAt: new Date(started).toISOString(), respondedAt,
      },
    };
  } catch (e) {
    if(attempt.sent)await record({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : '오류',
      request:attempt.sent,response:attempt.response });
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
  const { output, call } = await respond(await selectRoute(key,name), key, {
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
  const route=await selectRoute(key,name);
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
      output = (await respond(route, key, include ? { ...body, include } : body, fetcher)).output;
    } catch (e) {
      // A model without reasoning may refuse the reasoning include: ask once more without it.
      if (!(e instanceof ModelRequestError && e.upstreamStatus === 400 && include && round === 0)) throw e;
      include = undefined;
      output = (await respond(route, key, body, fetcher)).output;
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
export async function embedTexts(key: ModelKey, task: string, texts: string[], fetcher: typeof fetch = fetch): Promise<number[][]> {
  const route=await selectRoute(key,task,true);
  const run = async () => {
    const attempt:Attempt={};
    const started = Date.now();
    const record = (r: Omit<ModelCallRecord, 'task' | 'model' | 'ms'>) =>
      route.experimentId ? undefined : route.registry?.record({ task, model: embeddingModel, ms: Date.now() - started, ...r }).catch(() => {});
    try {
      const r=await transmit(route,key,{model:embeddingModel,input:texts,dimensions:embeddingDims},fetcher,attempt);
      const data = Array.isArray(r.data) ? [...r.data].sort((a, b) => a.index - b.index) : [];
      if (data.length !== texts.length || data.some((d) => !Array.isArray(d.embedding) || d.embedding.length !== embeddingDims))
        throw Error('임베딩 결과 형식이 올바르지 않습니다.');
      await record({ ok: true, inputTokens: r.usage?.prompt_tokens ?? r.usage?.total_tokens, outputTokens: 0 });
      return data.map((d) => d.embedding as number[]);
    } catch (e) {
      if(attempt.sent)await record({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : '오류' });
      throw e;
    }
  };
  return !route.experimentId && route.registry?.trace ? route.registry.trace(task, run) : run();
}
