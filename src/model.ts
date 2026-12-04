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
export async function askModel(
  key: ModelKey,
  name: string,
  schema: Schema,
  instructions: string,
  input: unknown,
  fetcher: typeof fetch = fetch,
) {
  const result = await fetcher('https://api.openai.com/v1/responses', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(75_000),
    headers: { Authorization: 'Bearer ' + key.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: key.model,
      store: false,
      instructions,
      input: JSON.stringify(input),
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    }),
  });
  if (!result.ok) {
    const body = await result.json().catch(() => null);
    throw new ModelRequestError(result.status, body?.error?.code);
  }
  const r = await result.json();
  if (r.status !== 'completed' || !Array.isArray(r.output)) throw Error('완료된 모델 결과가 없습니다.');
  const t = r.output
    .filter((v: { type: string }) => v.type === 'message')
    .flatMap((v: { content: { type: string; text?: string }[] }) => v.content)
    .filter((v: { type: string }) => v.type === 'output_text')
    .map((v: { text: string }) => v.text)
    .join('');
  if (!t) throw Error('모델 답변 대기');
  return JSON.parse(t);
}
