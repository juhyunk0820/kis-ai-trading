// 설계의 예시와 v0.5.0 기준 파일만 읽는다. 앱과 DB는 실행하지 않는다.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8').replaceAll('\r', '');
let links = 0, diagrams = 0;
for (const file of ['README.md', 'data-model.md', 'integration.md', 'verification.md', '../../../GLOSSARY.md']) {
  const doc = read(file);
  for (const [, href] of doc.matchAll(/\]\(([^)]+)\)/g)) {
    if (href.startsWith('https://')) continue;
    const url = new URL(href, new URL(file, import.meta.url));
    assert.ok(existsSync(fileURLToPath(url)), href);
    links++;
  }
  assert.doesNotMatch(doc, /[ \t]+$/m);
  assert.equal((doc.match(/^~~~\w+$/gm) || []).length, (doc.match(/^~~~$/gm) || []).length);
  diagrams += (doc.match(/^~~~mermaid$/gm) || []).length;
}
assert.equal(diagrams, 4);
const cases = [...read('verification.md').matchAll(/^\| ([A-R]) \|/gm)].map(m => m[1]);
assert.equal(cases.join(''), 'ABCDEFGHIJKLMNOPQR');
const sql = name => read('../../../src/' + name + '.sql').replace(/\s+/g, '').toLowerCase();
const anchors = [
  ['schema', 'unique(candidate_id)'],
  ['schema', 'primarykey(market,symbol)'],
  ['evaluation-schema', 'markertextprimarykey'],
  ['evaluation-schema', 'unique(market,trading_date)'],
  ['history-schema', 'primarykey(market,kind,symbol,day,revision)'],
  ['daily-report-schema', 'report_order_states(origin,order_id,observed_atdesc,sequencedesc)'],
  ['trace-schema', 'call_idbigintprimarykey'],
  ['strategy-schema', 'primarykey(market,version)'],
  ['instrument-schema', 'primarykey(division,code)'],
  ['instrument-schema', 'receipt_notextprimarykey'],
  ['financial-schema', 'primarykey(market,symbol)'],
  ['kb-schema', 'unique(doc_id,seq)'],
];
for (const [name, key] of anchors) assert.ok(sql(name).includes(key), name + ' ' + key);
const kinds = read('../../../src/semantic/refs.ts').match(/const refKinds = \[([^\]]+)\]/)[1];
assert.equal(kinds.split(',').length, 13);

// 계약 예시의 동일 회차, 시간 순서, 미확인 수량과 미제출 표현을 대조한다.
const sample = JSON.parse(read('integration.md').match(/~~~json\n([\s\S]+?)\n~~~/)[1]);
assert.equal(sample.ref, ['decision', 'plan-' + sample.market + '-' + sample.tradingDay, 'S1'].join(':'));
const times = [sample.marketCutoff, sample.power.checkedAt, sample.requestedAt, sample.outcomeAsOf].map(Date.parse);
assert.ok(times.every((t, i) => Number.isFinite(t) && (!i || times[i-1] < t)));
assert.equal(sample.decision.proposedShares, 3);
assert.equal(sample.power.shares, 8);
assert.equal(sample.attempts[0].shares, null);
assert.equal(sample.attempts[0].sent, false);
assert.deepEqual(sample.execution, {status:'not_submitted',order:null,filledShares:null});
assert.deepEqual(sample.evidence[0], {ref:'edition:demo1',delivery:'confirmed',citation:'unsupported'});

// K의 예시에서 외부 주문, 같은 시각 정정, 이후 관측을 섞지 않는다.
const observations = [
  ['app', 'o1', 10, 1, 0], ['app', 'o1', 20, 2, 2],
  ['app', 'o1', 30, 3, 5], ['app', 'o1', 30, 4, 4],
  ['broker', 'o1', 30, 5, 9], ['app', 'o2', 30, 6, 7],
];
function appShares(cutoff) {
  return observations.filter(([origin,id,t]) => origin === 'app' && id === 'o1' && t <= cutoff)
    .sort((a,b) => b[2]-a[2] || b[3]-a[3])[0]?.[4] ?? null;
}
assert.deepEqual([9,10,20,30].map(appShares), [null,0,2,4]);
console.log({links, diagrams, acceptanceCases:cases.length, existingKeyChecks:anchors.length, example:'OK'});
