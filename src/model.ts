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
async function respond(key: ModelKey, body: Record<string, unknown>, fetcher: typeof fetch) {
  const result = await fetcher('https://api.openai.com/v1/responses', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(75_000),
    headers: { Authorization: 'Bearer ' + key.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: key.model, store: false, ...body }),
  });
  if (!result.ok) {
    const error = await result.json().catch(() => null);
    throw new ModelRequestError(result.status, error?.error?.code);
  }
  const r = await result.json();
  if (r.status !== 'completed' || !Array.isArray(r.output)) throw Error('완료된 모델 결과가 없습니다.');
  return r.output as { type: string; [k: string]: unknown }[];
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
  return outputJson(await respond(key, {
    instructions,
    input: JSON.stringify(input),
    text: { format: { type: 'json_schema', name, strict: true, schema } },
  }, fetcher));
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
      output = await respond(key, include ? { ...body, include } : body, fetcher);
    } catch (e) {
      // A model without reasoning may refuse the reasoning include: ask once more without it.
      if (!(e instanceof ModelRequestError && e.upstreamStatus === 400 && include && round === 0)) throw e;
      include = undefined;
      output = await respond(key, body, fetcher);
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
