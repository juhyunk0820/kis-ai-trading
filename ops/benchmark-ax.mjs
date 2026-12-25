// Compare a fixed sequence of single-source reads with the real AX composite tools.
// No user database, server, API key, broker, model, or UI is used.
import assert from 'node:assert/strict';
import { withAxFixture } from './ax-fixture-db.mjs';
import { questions, expected } from './ax-benchmark-fixtures.mjs';

const fact = (correct, ...refs) => ({ correct, refs });
function score(task, answers) {
  const required = expected[task];
  const missed = required.filter((refs, i) =>
    !answers[i]?.correct || refs.some((ref) => !answers[i].refs.includes(ref))).length;
  return { missed, correct: missed === 0 && answers.length === required.length };
}

function evidence(filings, news) {
  return [
    fact(filings.length === 1 && filings[0].title === '주요사항보고서', filings[0]?.ref),
    fact(news.length === 1 && news[0].title === '허용 뉴스', news[0]?.ref),
  ];
}

// The baseline follows the foreign keys, opening one source at a time. Its SQL is
// deliberately narrower than the AX tools, which also return context such as alerts.
async function separate(task, query) {
  if (task === 1) {
    const [candidate] = await query("SELECT id FROM candidates WHERE id='D-1'");
    const [p] = await query('SELECT * FROM order_proposals WHERE candidate_id=$1', [candidate.id]);
    const orders = await query('SELECT id FROM orders WHERE candidate_id=$1', [candidate.id]);
    return [
      fact(p.reason === '종목 비중 한도 초과', 'proposal:' + p.candidate_id),
      fact(p.status === 'pending', 'proposal:' + p.candidate_id),
      fact(orders.length === 0, 'candidate:' + candidate.id),
    ];
  }
  const [order] = await query("SELECT * FROM orders WHERE id='O-9'");
  const [candidate] = await query('SELECT * FROM candidates WHERE id=$1', [order.candidate_id]);
  if (task === 0) {
    const [signal] = await query('SELECT * FROM signals WHERE id=$1', [candidate.signal_id]);
    const [intent] = await query('SELECT * FROM strategy_intents WHERE candidate_id=$1', [candidate.id]);
    const [journal] = await query("SELECT * FROM journal WHERE order_id=$1 AND event='체결'", [order.id]);
    return [
      fact(signal.reason === '20일 고점 돌파' && intent.status === 'routed', 'signal:' + signal.id, 'intent:' + intent.id),
      fact(candidate.source === 'adopted', 'candidate:' + candidate.id),
      fact(order.status === 'filled' && order.filled === 3 && order.quantity === 3 && journal.detail === '3주 체결',
        'order:' + order.id, 'journal:' + journal.id),
    ];
  }
  const { market, symbol, created_at: at } = candidate;
  const filings = await query(`SELECT 'disclosure:'||receipt_no AS ref,report_name AS title FROM disclosures
    WHERE market=$1 AND symbol=$2 AND received_date <= ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date AND fetched_at <= $3`, [market, symbol, at]);
  const news = await query(`SELECT 'news:'||id AS ref,title FROM research WHERE market IN ($1,'WORLD')
    AND model_allowed AND as_of <= $2 AND received_at <= $2`, [market, at]);
  return evidence(filings, news);
}

async function composite(task, tool) {
  const answer = await tool(task === 2 ? 'decision_replay' : 'order_lineage', { ref: task === 1 ? 'proposal:D-1' : 'order:O-9' });
  if (answer.error) throw new Error(answer.error);
  if (task === 2) return evidence(answer.knownThen.disclosures, answer.knownThen.news);
  const step = (name) => answer.steps.find((s) => s.step === name);
  if (task === 1) {
    const proposal = step('제안(오너 확인 대기)');
    return [
      fact(proposal?.summary.includes('종목 비중 한도 초과'), proposal?.ref),
      fact(answer.status === '오너 확인을 기다리는 제안', proposal?.ref),
      fact(!step('주문'), step('장전 AI 판단')?.ref),
    ];
  }
  const signal = step('시그널'), candidate = step('채택 전략 후보'), journal = step('일지: 체결');
  return [
    fact(signal?.summary.includes('20일 고점 돌파') && !!step('주문 경로로 넘김'), signal?.ref, step('매매 의도')?.ref),
    fact(!!candidate, candidate?.ref),
    fact(answer.status === '주문 filled(체결 3/3주)' && journal?.summary === '3주 체결', step('주문')?.ref, journal?.ref),
  ];
}

async function benchmark(db) {
  await import('../src/semantic/tools.ts');
  const { runTool } = await import('../src/ax-registry.ts');
  const ctx = { mode: 'fixture', owner: true, now: () => new Date() };
  const client = await db.connect();
  const original = db.query;
  let sql = 0;
  try {
    // The tools use the exported pg.Pool. Pin all reads to this benchmark's snapshot.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    db.query = (...args) => { sql++; return client.query(...args); };
    const rows = [];
    async function measure(task, method) {
      let calls = 0;
      sql = 0;
      const start = performance.now();
      const result = method === 'individual'
        ? await separate(task, async (...args) => { calls++; return (await db.query(...args)).rows; })
        : await composite(task, (...args) => { calls++; return runTool(...args, ctx); });
      const elapsed = performance.now() - start;
      return { task, method, calls, sql, elapsed, ...score(task, result) };
    }
    const methods = ['individual', 'ax'];
    for (let trial = -4; trial < 30; trial++) {
      for (const task of questions.keys()) {
        for (const method of trial % 2 ? methods.toReversed() : methods) {
          const sample = await measure(task, method);
          if (trial >= 0) rows.push(sample);
        }
      }
    }
    for (const task of questions.keys()) {
      for (const method of methods) {
        const trials = rows.filter((r) => r.task === task && r.method === method);
        const n = trials.length;
        const times = trials.map((r) => r.elapsed).sort((a, b) => a - b);
        const missed = trials.reduce((a, r) => a + r.missed, 0);
        console.log(JSON.stringify({
          task: task + 1, method, n, passed: trials.filter((r) => r.correct).length,
          calls: trials[0].calls, sql: trials[0].sql,
          missingRate: missed / (expected[task].length * n),
          medianMs: +((times[n / 2 - 1] + times[n / 2]) / 2).toFixed(2),
          p95Ms: +times[Math.ceil(n * 0.95) - 1].toFixed(2),
        }));
        assert.ok(trials.every((r) => r.calls === trials[0].calls && r.sql === trials[0].sql));
      }
    }
    assert.ok(rows.every((r) => r.correct), 'Answer or source mismatch');
  } finally {
    db.query = original;
    await client.query('ROLLBACK');
    client.release();
  }
}

// Reject a missing reference and the inclusion of a second, disallowed article.
const filing = { title: '주요사항보고서', ref: 'disclosure:2026120400001' };
const article = { title: '허용 뉴스', ref: 'news:N-1' };
assert.equal(score(2, evidence([filing], [{ title: article.title }])).missed, 1);
assert.equal(score(2, evidence([filing], [article, { ref: 'news:N-2' }])).correct, false);

await withAxFixture(benchmark);
