import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

// 지식 저장소: bigram·조각 나누기, 출처별 색인, 키워드+의미 검색(RRF), 시점 제한, 재색인은 바뀐 글만.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
const namespace = 'test_kb_' + randomUUID().replaceAll('-', '');
if (connection) {
  const url = new URL(connection);
  url.searchParams.set('options', '-c search_path=' + namespace);
  process.env.DATABASE_URL = url.href;
}
process.env.APP_MODE = 'paper';
const kb = await import('../src/knowledge.ts');

test('bigram: 조사가 붙어도 겹치는 조각이 생기고, 영문·숫자는 단어 그대로', () => {
  const a = kb.bigrams('반도체를 팔았다'), b = kb.bigrams('반도체 업황');
  assert.ok(a.includes('반도') && a.includes('도체') && b.includes('반도') && b.includes('도체'));
  assert.deepEqual(kb.bigrams('HBM 005930 a'), ['hbm', '005930']);
});

test('조각: 800자 안팎, 문장 경계, 100자 겹침', () => {
  const text = Array.from({ length: 40 }, (_, i) => `${i}번째 문장은 시장 흐름을 설명합니다.`).join(' ');
  const parts = kb.chunk(text);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every((p) => p.length <= 800));
  assert.ok(parts[1].startsWith(parts[0].slice(-60).trim().slice(0, 10)) || text.indexOf(parts[1]) < text.indexOf(parts[0]) + parts[0].length, 'overlap');
  assert.deepEqual(kb.chunk('짧은 글'), ['짧은 글']);
  assert.deepEqual(kb.chunk('  '), []);
});

test('색인·검색: 출처별 글, 시점 제한, 의미 검색 합치기, 바뀐 글만 다시', { skip: !connection }, async (t) => {
  const pool = new pg.Pool({ connectionString: connection });
  const dir = await mkdtemp(join(tmpdir(), 'kb-'));
  await writeFile(join(dir, 'owner'), 'pw');
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  await pool.query('CREATE SCHEMA ' + namespace);
  const { db, initDb } = await import('../src/db.ts');
  try {
    await initDb();
    await import('../src/ai-roles.ts');
    const { axTool } = await import('../src/ax-registry.ts');
    assert.ok(axTool('knowledge_search') && axTool('knowledge_status'));
    await db.query(`INSERT INTO reports(id,title,body,as_of) VALUES
      ('R-1','12월 3일 평가서','반도체 비중이 높아 변동성이 큽니다. SK하이닉스 일부를 줄이는 것을 검토합니다.','2026-12-03T06:00Z'),
      ('R-2','12월 9일 평가서','배당주 중심으로 현금 흐름이 안정적입니다.','2026-12-09T06:00Z')`);
    await db.query(`INSERT INTO research(id,market,title,summary,as_of,received_at,model_allowed) VALUES
      ('N-1','WORLD','미국 금리 동결','연준이 금리를 동결했다.','2026-12-10T19:00Z','2026-12-10T19:05Z',true),
      ('N-2','WORLD','비공개 리서치','모델 금지 자료','2026-12-10T19:00Z','2026-12-10T19:05Z',false)`);
    await db.query(`INSERT INTO disclosures(receipt_no,symbol,corp_name,report_name,filer,received_date,fetched_at) VALUES
      ('20261208000001','000660','SK하이닉스','주요사항보고서(유상증자결정)','SK하이닉스','2026-12-08','2026-12-08T09:00Z')`);

    // Embeddings: a fake model that maps text mentioning 반도체/하이닉스 near one axis, everything else near another.
    let embedCalls = 0;
    const fetcher: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body));
      embedCalls++;
      assert.equal(body.model, 'text-embedding-3-small');
      return Response.json({ usage: { prompt_tokens: 10 }, data: (body.input as string[]).map((t, index) => {
        const v = new Array(1536).fill(0);
        v[/반도체|하이닉스|메모리/.test(t) ? 0 : 1] = 1; v[2] = 0.1;
        return { index, embedding: v };
      }) });
    };
    const key = { apiKey: 'k', model: 'm' };
    const first = await kb.indexTick(key, fetcher);
    const vector = await kb.vectorReady();
    assert.equal(first.changed, 4, 'reports 2, allowed news 1, disclosure 1');
    assert.equal(first.embedded, vector ? 4 : 0);
    assert.deepEqual(await kb.indexTick(key, fetcher), { changed: 0, embedded: 0, behind: false }, 'nothing changed');

    const hits = await kb.searchKnowledge({ query: '반도체 비중을 줄였나?' }, key, fetcher);
    assert.equal(hits[0].ref, 'report:R-1');
    assert.ok(hits[0].matchedBy.includes('키워드'));
    if (vector) {
      // "메모리 업황" shares no bigram with the report but is close in the fake embedding space.
      const semantic = await kb.searchKnowledge({ query: '메모리 업황' }, key, fetcher);
      assert.ok(semantic.some((h) => h.ref === 'report:R-1' && h.matchedBy.includes('의미')));
    }
    // Point in time: on Dec 5 the Dec 8 disclosure and Dec 9 report were not known yet.
    const past = await kb.searchKnowledge({ query: '하이닉스 유상증자', asOf: new Date('2026-12-05T00:00Z') }, null);
    assert.ok(past.every((h) => h.knownAt <= '2026-12-05T00:00:00.000Z'));
    assert.ok(!past.some((h) => h.ref.startsWith('disclosure:')));
    const now = await kb.searchKnowledge({ query: '하이닉스 유상증자', kinds: ['disclosure'], symbol: '000660' }, null);
    assert.equal(now[0].ref, 'disclosure:20261208000001');
    assert.equal((await kb.searchKnowledge({ query: '비공개 리서치' }, null)).length, 0, 'model_allowed=false is never indexed');

    // A daily report still waiting for its analysis is indexed once ready, even though its as_of does not move.
    await db.query(`INSERT INTO reports(id,title,body,as_of,analysis_status) VALUES('R-3','장 마감 보고서','초안','2026-12-10T07:00Z','pending')`);
    assert.equal((await kb.indexTick(key, fetcher)).changed, 0);
    await db.query(`UPDATE reports SET body='원자재 가격 급등 분석', analysis_status='ready' WHERE id='R-3'`);
    assert.equal((await kb.indexTick(key, fetcher)).changed, 1);
    assert.ok((await kb.searchKnowledge({ query: '원자재 급등' }, null)).some((h) => h.ref === 'report:R-3'));
    // Full pages continue from their last row instead of reading the same page again.
    await db.query(`INSERT INTO journal(event_key,occurred_at,event,detail) SELECT 'k'||g, '2026-01-01T00:00Z'::timestamptz + g * interval '1 minute', '기록', '항목 '||g FROM generate_series(1,5) g`);
    const p1 = await kb.indexTick(null, fetcher, 2), p2 = await kb.indexTick(null, fetcher, 2), p3 = await kb.indexTick(null, fetcher, 2);
    assert.ok(p1.behind && p2.behind);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM kb_docs WHERE kind='journal'`)).rows[0].n, 5, JSON.stringify([p1, p2, p3]));
    // A changed report is re-chunked (and re-embedded); the others stay.
    await db.query(`UPDATE reports SET body = body || ' 추가: 2차전지 비중도 점검합니다.', as_of = now() WHERE id='R-2'`);
    const again = await kb.indexTick(key, fetcher);
    assert.equal(again.changed, 1);
    // A later edition cannot stand in for the original, even with a backdated publication timestamp.
    const revisedAt=new Date('2026-12-10T12:00:00Z');
    await db.query("UPDATE kb_docs SET known_at=$1,indexed_at=$1::timestamptz+interval '1 second' WHERE id='report:R-2'",[revisedAt]);
    assert.ok(!(await kb.searchKnowledge({query:'2차전지',asOf:revisedAt})).some(hit=>hit.ref==='report:R-2'));
    assert.ok((await kb.searchKnowledge({ query: '2차전지' }, null)).some((h) => h.ref === 'report:R-2'));
    const status = await kb.knowledgeStatus();
    assert.equal(status.vector, vector);
    assert.equal(status.kinds.find((k) => k.kind === 'report')!.docs, 3);
    const calls = (await db.query(`SELECT role,task FROM ai_calls WHERE task LIKE 'kb_%' LIMIT 1`)).rows;
    if (vector) assert.deepEqual(calls[0], { role: 'knowledge', task: 'kb_embed' });
    assert.ok(embedCalls >= (vector ? 3 : 0));
    await t.test('임베딩 장애 때는 실제 키워드 일치만 반환하고, 검색하지 못한 경우는 실패로 구분한다', {skip:!vector}, async () => {
      const unavailable = async () => new Response(null, {status:503});
      const found = await kb.searchKnowledge({query:'반도체'}, key, unavailable);
      assert.equal(found[0].ref, 'report:R-1');
      assert.deepEqual(found[0].matchedBy, ['키워드']);
      await assert.rejects(kb.searchKnowledge({query:'unmatchedterm'}, key, unavailable));
    });
    await t.test('최근 2일 안에 같은 시각으로 등록된 자료도 끝까지 읽고 재확인을 마친다', async () => {
      await db.query(`INSERT INTO journal(event_key,occurred_at,event,detail)
        SELECT 'recent'||g, now() - interval '1 hour', '최근', '항목 '||g FROM generate_series(1,5) g`);
      for (let i = 0; i < 8; i++) {
        if (!(await kb.indexTick(null, fetcher, 2)).behind) break;
        assert.ok(i < 7, 'recent pages never drained');
      }
      assert.equal((await db.query("SELECT count(*)::int AS n FROM kb_docs WHERE kind='journal'")).rows[0].n, 10);
      await db.query("UPDATE journal SET detail='변경검증' WHERE event_key='recent5'");
      for (let i = 0; i < 6; i++) if (!(await kb.indexTick(null, fetcher, 2)).behind) break;
      assert.ok((await kb.searchKnowledge({query:'변경검증'}, null)).some(h=>h.text.includes('변경검증')));
      await db.query(`INSERT INTO reports(id,title,body,as_of)
        SELECT 'batch'||g, '보고', '대조 '||g, now() - interval '1 hour' FROM generate_series(1,4) g`);
      for (let i=0; i<8; i++) {
        if (!(await kb.indexTick(null,fetcher,2)).behind) break;
        assert.ok(i < 7, 'overlapping recent sweeps never drained');
      }
      assert.equal((await db.query("SELECT 1 FROM kb_docs WHERE id LIKE 'report:batch%'")).rowCount,4);
    });
    await t.test('모델 사용 철회와 삭제는 검색·임베딩에서 즉시 제외한다', async () => {
      await db.query("UPDATE research SET model_allowed=false WHERE id='N-1'");
      await db.query("DELETE FROM reports WHERE id='R-1'");
      await db.query("UPDATE reports SET analysis_status='pending' WHERE id='R-3'");
      const removed = ['news:N-1','report:R-1','report:R-3'];
      for (const k of [null, key]) {
        const result = await kb.searchKnowledge({query:'반도체 금리 원자재',limit:20}, k, fetcher);
        assert.ok(!result.some(h => removed.includes(h.ref)));
      }
      if (vector) {
        await db.query('UPDATE kb_chunks SET embedded_at=NULL WHERE doc_id=ANY($1)',[removed]);
        await kb.embedPending(key, {fetcher});
        assert.equal((await db.query('SELECT 1 FROM kb_chunks WHERE doc_id=ANY($1) AND embedded_at IS NOT NULL',[removed])).rowCount,0);
      }
      await kb.indexTick(null,fetcher);
      assert.equal((await db.query('SELECT 1 FROM kb_docs WHERE id=ANY($1)',[removed])).rowCount,0);
    });
  } finally {
    await db.end();
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});
