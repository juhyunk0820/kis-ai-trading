import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { archiveMarkdown } from '../src/archive-markdown.ts';
import { readArchive } from '../src/archive.ts';

test('Markdown headings, emphasis, lists and tables survive without interpreting HTML or private links', () => {
  const blocks = archiveMarkdown('## 평가서\n\n**평가 기준 시각:** 12월 4일\n\n- 첫 항목\n- [출처](https://example.org/)\n\n|시장|평가|\n|---|---|\n|KR|1|\n\n[악성](javascript:alert(1)) <img src=x onerror=alert(1)>');
  assert.deepEqual(blocks[0], { type:'heading', depth:2, runs:[{text:'평가서'}] });
  assert.deepEqual(blocks[1], {type:'text',runs:[{bold:true,text:'평가 기준 시각:'},{text:' 12월 4일'}]});
  assert.equal(blocks[2].type, 'list');
  assert.equal(blocks[3].type, 'table');
  assert.ok(JSON.stringify(blocks).includes('"url":"https://example.org/"'));
  assert.ok(!JSON.stringify(blocks).includes('"url":"javascript:'));
  assert.ok(!JSON.stringify(blocks).includes('"type":"html"'));
});

test('owner-only question list/detail and invalid bookmarks are rejected before reading any data', async () => {
  for (const path of ['/questions','/questions/1']) assert.equal((await readArchive('/api/archive'+path,new URLSearchParams(),false)).status,403);
  for (const [path,query] of [['/reports','cursor=bogus'],['/reports','kind=UNKNOWN'],['/questions','cursor=9999999999999999999'],['/questions/%E0',''],['/reports/%00','']])
    assert.equal((await readArchive('/api/archive'+path,new URLSearchParams(query),true)).status,400);
});

test('PostgreSQL archive keeps legacy reports and questions, paginates tied microseconds and searches past page 5', {
  skip: !process.env.TEST_EXTERNAL_DATABASE_URL,
}, async () => {
  const pool = new pg.Pool({connectionString:process.env.TEST_EXTERNAL_DATABASE_URL});
  const c = await pool.connect();
  const namespace = 'archive_test_'+randomUUID().replaceAll('-','');
  try {
    await c.query('BEGIN');
    await c.query('CREATE SCHEMA '+namespace);
    await c.query('SET LOCAL search_path TO '+namespace);
    await c.query(await readFile(new URL('../src/schema.sql',import.meta.url),'utf8'));
    await c.query("INSERT INTO chat_messages(question,answer,sources) VALUES('기존 질문','**과거 답변**','[]')");
    await c.query(await readFile(new URL('../src/archive-schema.sql',import.meta.url),'utf8'));
    await c.query("INSERT INTO reports(id,title,body,as_of,sources) SELECT 'R-'||n,'평가 '||n, CASE WHEN n=1 THEN '특수 %_' ELSE '평가' END, '2026-12-01 00:00:00.123456Z'::timestamptz + ((n%3)||' microseconds')::interval, '[]' FROM generate_series(1,125) n");
    await c.query("INSERT INTO reports(id,title,body,as_of,sources) VALUES('R-CLOSE-US-2026-12-03','미국 마감','## 전일 요약',now(),'[\"portfolio\"]'),('R-KST-2026-12-03-0900','예약','예약 본문',now(),'[]')");
    const api = async (path: string, query = '') => {
      const res = await readArchive('/api/archive'+path,new URLSearchParams(query),true,c);
      assert.equal(res.status,200);
      return res.body as {items: {id:string;kind?:string;status?:string}[];next:string|null;blocks: {type:string}[];sources:string[];status:string};
    };
    const seen = new Set();
    let cursor: string | null = null;
    do {
      const page = await api('/reports',cursor ? 'cursor='+encodeURIComponent(cursor) : '');
      assert.ok(page.items.length<=20);
      for (const item of page.items) { assert.ok(!seen.has(item.id)); seen.add(item.id); }
      cursor = page.next;
    } while (cursor);
    assert.equal(seen.size,127);
    assert.equal((await api('/reports','q='+encodeURIComponent('특수 %_'))).items[0].id, 'R-1');
    assert.equal((await api('/reports','kind=us_close')).items[0].id, 'R-CLOSE-US-2026-12-03');
    assert.equal((await api('/reports','kind=scheduled')).items.length,1);
    const close = await api('/reports/R-CLOSE-US-2026-12-03');
    assert.equal(close.blocks[0].type,'heading'); assert.deepEqual(close.sources,['portfolio']);
    const owner = await api('/questions','q='+encodeURIComponent('과거 답변'));
    assert.equal(owner.items.length,1); assert.equal((await api('/questions/'+owner.items[0].id)).status,'answered');
    await c.query("INSERT INTO chat_messages(question,answer,sources,status,as_of) VALUES('중단 상태','','[]','pending',now()-interval '1 hour'),('질문 실패','답변 실패 이유','[]','failed',now())");
    assert.deepEqual((await api('/questions')).items.map(i=>i.status),['failed','interrupted','answered']);
  } finally {
    await c.query('ROLLBACK'); c.release(); await pool.end();
  }
});
