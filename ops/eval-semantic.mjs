// 앱 데이터 이해 계층 평가: eval/semantic-questions.json의 교차 질문 30개를 AX 총괄 AI와 같은 도구·규칙으로 묻고,
// 질문마다 기대한 도구를 불렀는지, 도구 호출 수, 모델 왕복, 토큰, 걸린 시간을 잰다. 주문·설정은 바꾸지 않는다(카드 없음, 조회 도구만).
//   docker compose exec app node ops/eval-semantic.mjs                 (합성 도구 있음 = 지금 구조)
//   docker compose exec app node ops/eval-semantic.mjs --baseline      (합성 도구·ref 없이 = 이전 구조와 비교)
//   docker compose exec app node ops/eval-semantic.mjs --only Q01,Q08 --out /tmp/eval.json
// OpenAI 키는 홈 서버에 등록된 것(ops/Register-Credentials.ps1)을 쓴다. 질문 하나에 모델 호출이 최대 6번이라 30문항이면 비용이 든다.
// 결과는 앱 데이터 폴더(DATA_DIR)의 eval/semantic-<날짜>-<now|baseline>.json에 저장되고 요약이 출력된다.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { credentials, dataDir, mode } from '../src/config.ts';
import { db } from '../src/db.ts';
import { askModelWithTools } from '../src/model.ts';
import { runTool, setResultShaper } from '../src/ax-registry.ts';
import { readRules, supervisorTools } from '../src/ax-supervisor.ts';
import { semanticTools } from '../src/semantic/tools.ts';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const baseline = args.includes('--baseline');
const only = opt('--only')?.split(',') ?? null;
const set = JSON.parse(await readFile(new URL('../eval/semantic-questions.json', import.meta.url), 'utf8'));
const questions = set.questions.filter((q) => !only || only.includes(q.id));
const key = (await credentials()).openai;
if (!key) { console.error('OpenAI 키가 등록되지 않았습니다. ops/Register-Credentials.ps1 을 먼저 실행하세요.'); process.exit(2); }

const semanticNames = new Set(semanticTools.map((t) => t.name));
const ctx = { mode, owner: true, now: () => new Date() };
const tools = supervisorTools(ctx, false).filter((t) => !baseline || !semanticNames.has(t.name));
// Baseline = the structure before the layer: no composite tools, no refs on rows, no rule pointing at them.
if (baseline) setResultShaper((_t, r) => r);
const rules = baseline ? readRules.split(' 여러 표에 걸친')[0] : readRules;
const instructions = '오너의 개인 포트폴리오 분석가다. 한국어로 답하고, 확인된 수치와 기록 시각만 말하라. 이 답변은 조회와 설명 전용이다.' + rules;
const schema = { type: 'object', properties: { answer: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } },
  required: ['answer', 'evidence'], additionalProperties: false };

const results = [];
// 실제로 요청에 실린 모델(역할별 모델 지정이 있으면 key.model과 다를 수 있다).
const models = new Set();
for (const q of questions) {
  const called = [];
  let bytes = 0, rounds = 0, inputTokens = 0, outputTokens = 0;
  // Count model round trips and tokens from the responses themselves.
  const fetcher = async (url, init) => {
    const res = await fetch(url, init);
    rounds++;
    try { const m = JSON.parse(init?.body ?? '{}').model; if (m) models.add(m); } catch {}
    try { const u = (await res.clone().json()).usage; inputTokens += u?.input_tokens ?? 0; outputTokens += u?.output_tokens ?? 0; } catch {}
    return res;
  };
  const call = async ({ name, arguments: a }) => {
    let raw = {};
    try { raw = JSON.parse(a || '{}'); } catch {}
    let result;
    try { result = tools.some((t) => t.name === name) ? await runTool(name, raw, ctx) : { error: '사용할 수 없는 도구입니다: ' + name }; } catch { result = { error: '도구를 실행하지 못했습니다: ' + name }; }
    called.push(name);
    const text = JSON.stringify({ sourceId: 'T-' + called.length, result });
    const returned = text.length > 12_000 ? text.slice(0, 12_000) + ' …(잘림)' : text;
    bytes += Buffer.byteLength(returned, 'utf8');
    return returned;
  };
  const started = Date.now();
  let answer = '', error = null;
  try {
    const out = await askModelWithTools(key, 'ax_answer', schema, instructions, { question: q.question, history: [], sources: [] }, tools, call, { fetcher });
    answer = String(out.answer ?? '');
  } catch (e) { error = String(e?.message ?? e).slice(0, 200); }
  const hit = q.expectTools.some((t) => called.includes(t));
  results.push({ id: q.id, group: q.group, question: q.question, expectTools: q.expectTools, called, hit, toolCalls: called.length,
    toolBytes: bytes, rounds, inputTokens, outputTokens, ms: Date.now() - started, answer: answer.slice(0, 1500), error });
  console.log(`${q.id} ${hit ? '✓' : '✗'} 도구 ${called.length}회 [${called.join(', ')}] 왕복 ${rounds} 토큰 ${inputTokens}+${outputTokens} ${Date.now() - started}ms${error ? ' 오류: ' + error : ''}`);
}

const avg = (f) => Math.round(results.reduce((s, r) => s + f(r), 0) / Math.max(results.length, 1) * 10) / 10;
const summary = {
  mode: baseline ? 'baseline' : 'now', models: [...models], mixedModels: models.size > 1, at: new Date().toISOString(), questions: results.length,
  hitRate: Math.round(results.filter((r) => r.hit).length / Math.max(results.length, 1) * 1000) / 10,
  avgToolCalls: avg((r) => r.toolCalls), avgRounds: avg((r) => r.rounds), avgInputTokens: avg((r) => r.inputTokens),
  avgOutputTokens: avg((r) => r.outputTokens), avgMs: avg((r) => r.ms), errors: results.filter((r) => r.error).length,
};
const dir = join(dataDir, 'eval');
const file = opt('--out') ?? join(dir, `semantic-${summary.at.slice(0, 10)}-${summary.mode}.json`);
await mkdir(opt('--out') ? join(file, '..') : dir, { recursive: true });
await writeFile(file, JSON.stringify({ summary, results }, null, 1));
console.log('\n요약', JSON.stringify(summary), '\n저장:', file);
await db.end();
