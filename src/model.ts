export type ModelKey = { apiKey: string; model: string };
type Schema = Record<string, unknown>;
export const objectSchema = (properties: Schema) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const textField = { type: 'string' };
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
  if (!result.ok) throw Error('모델 서비스 오류 (' + result.status + ')');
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
