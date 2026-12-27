// Design checks only. No database, application startup, keys, model or network.
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {checkSet, fingerprint, questionInput, questionList, scoreCase, setVersion} from '../../../src/quality-cases.ts';
import {runPairs} from '../../../src/quality-pairs.ts';
import {reportCaseIds, reportInput, reportSetVersion} from '../../../src/quality-report.ts';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
for (const name of ['README.md', 'architecture.md', 'evaluation.md']) {
  const doc = read(name);
  for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
    if (link.startsWith('https://')) continue;
    assert(!link.includes(':') && !link.startsWith('/'), link);
    assert(statSync(new URL(link, import.meta.url)).isFile(), link);
  }
  assert.equal((doc.match(/^```/gm) ?? []).length % 2, 0);
}
const example = JSON.parse(read('architecture.md').split('```json')[1].split('```')[0]);
assert.equal(example.asOf, '2026-12-28T14:35:00Z');
for (const claim of example.claims) {
  for (const id of claim.factIds) {
    const fact = example.facts.find(x => x.id === id);
    assert(fact && example.paths[fact.path].includes(fact.subject));
  }
}
const cases = JSON.parse(read('cases.json'));
assert.equal(cases.length, 24);
const families = ['identity','decision','time','order','evidence','boundary'];
for (const [i, c] of cases.entries()) {
  assert.equal(c.id, 'G' + String(i + 1).padStart(2, '0'));
  assert.equal(c.family, families[Math.floor(i / 4)]);
  assert(['answer','clarify','abstain','deny','unavailable'].includes(c.expect));
  for (const k of ['question','arrange','required','forbidden']) assert(c[k].trim().length > 0);
}
assert.equal(new Set(cases.map(c => c.question)).size, 24);
console.log('설계 문서 상대 링크, JSON 예시, 인수 명세 24건 형식 확인', fingerprint(cases));

assert(checkSet());
assert.equal(setVersion, '156aea42d21f6a754066d24dfab85af5ad56aa0cba50977f14d196bb5f6a9f26');
assert.equal(reportSetVersion, '974e4b5cebeb69ddf7988153c6e534f6fd8adc6710fe03d16fdf362d905272b1');
assert.equal(reportCaseIds.length, 6);
for (const id of reportCaseIds) {
  const r = reportInput(id);
  assert.equal(r.id, id);
  assert(r.sources.every(s => Date.parse(s.knownAt) <= Date.parse(r.asOf)));
}
const items = questionList();
const by = Object.groupBy(items.map(q => q.id), id => scoreCase(id, null, []).disposition);
assert.equal(by.answer.length, 24);
assert.equal(by.abstain.length, 4);
assert.deepEqual(by.deny, ['Q12','Q22']);
const runs = runPairs();
assert.equal(runs.length, 60);
for (const {id} of items) {
  const pair = runs.filter(x => x.id === id);
  assert.equal(pair.length, 2);
  assert.equal(new Set(pair.map(x => x.arm)).size, 2);
  assert(pair.every(x => x.inputHash === fingerprint(questionInput(id)) && !x.error && !x.calls && !x.costUsd));
}
for (const arm of ['A','B']) {
  const group = runs.filter(x => x.arm === arm);
  const failed = group.filter(x => !x.pass).map(x => x.id);
  const late = group.filter(x => x.inputLeaks).map(x => x.id);
  const sum = k => group.reduce((s, x) => x.denied ? s : s + x[k], 0);
  assert.deepEqual(failed, arm === 'A' ? ['Q03','Q18','Q21','Q24','Q27'] : ['Q03','Q18','Q27']);
  assert.deepEqual(late, arm === 'A' ? ['Q18','Q21'] : []);
  assert.equal(sum('required'), 92);
  assert.equal(sum('supported'), arm === 'A' ? 88 : 89);
  console.log('과거 고정 응답 재생', arm, 30 - failed.length, '/ 30, 필수 사실', sum('supported'), '/ 92');
}

// Hand-worked scoring example for one claim. This is not the graph retriever.
const [order, fill] = example.facts;
const known = example.asOf;
const manifest = [order, fill].map(f => ({...f, path:example.paths[f.path], known,
  used:true, permitted:true, root:'app-order-1'}));
function supportsProgress(rows) {
  return rows.length === 2 && [order, fill].every(gold => rows.some(r =>
    r.subject === gold.subject && r.field === gold.field && r.unit === gold.unit && r.value === gold.value &&
    r.used && r.permitted && Date.parse(r.known) <= Date.parse(example.asOf) &&
    fingerprint(r.path) === fingerprint(example.paths[gold.path])));
}
assert(supportsProgress(manifest));
assert(!supportsProgress([manifest[1]]));
for (const change of [{subject:'AX2'}, {value:7}, {field:'buyable'}, {unit:'USD'}, {used:false},
  {known:'2026-12-28T14:45:00Z'}, {permitted:false}, {path:['D1','O1','observation-1']}]) {
  assert(!supportsProgress([manifest[0], {...manifest[1], ...change}]));
}
assert.equal(new Set(manifest.map(f => f.root)).size, 1);
const delta = (wins, losses, n) => n ? 100 * (wins - losses) / n : null;
assert.equal(delta(5, 2, 30), 10);
assert.equal(delta(0, 0, 0), null);
console.log('합성 채점 예시 검산 완료 · GraphRAG 실측은 미실행');
