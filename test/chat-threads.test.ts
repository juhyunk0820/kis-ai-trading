import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('Owner threads migrate the prior conversation, isolate histories and serialize retries', {skip:!connection}, async()=>{
  const namespace='test_threads_'+randomUUID().replaceAll('-','');
  const pool=new pg.Pool({connectionString:connection});
  const client=await pool.connect();
  try {
    await client.query('CREATE SCHEMA '+namespace);
    await client.query('SET search_path TO '+namespace);
    for(const name of ['schema.sql','archive-schema.sql'])await client.query(await readFile(new URL('../src/'+name,import.meta.url),'utf8'));
    await client.query("INSERT INTO chat_messages(question,answer,sources) SELECT '기존 '||i,'답변','[]' FROM generate_series(1,42) i");
    const url=new URL(connection!);
    url.searchParams.set('options','-c search_path='+namespace);
    process.env.DATABASE_URL=url.href;
    const {db,initDb}=await import('../src/db.ts');
    try {
      await initDb();await initDb();
      const {readThreads,reserveTurn}=await import('../src/chat-threads.ts');
      const {chat}=await import('../src/ax.ts');
      const get=async(path:string,query='')=>(await readThreads('/api/threads'+path,new URLSearchParams(query),true)).body as
        {items:{id:string;title:string;question:string;status:string;answer:string}[];next:string|null};
      assert.equal((await readThreads('/api/threads',new URLSearchParams(),false)).status,403);
      assert.deepEqual((await get('')).items.map(t=>t.title),['이전 대화']);
      const page=await get('/previous-messages');
      assert.equal(page.items[0].question,'기존 13');assert.equal(page.items.at(-1)?.question,'기존 42');
      assert.equal((await get('/previous-messages','before='+page.next)).items.length,12);
      const thread=randomUUID(),req=randomUUID();
      const reserve=await Promise.all([reserveTurn('동시 질문',thread,req),reserveTurn('동시 질문',thread,req)]);
      assert.deepEqual(reserve.map(r=>r.fresh).sort(),[false,true]);
      assert.equal(reserve[0].turn.id,reserve[1].turn.id);
      await assert.rejects(reserveTurn('요청 재사용',thread,req),/같은 메시지/);
      await assert.rejects(reserveTurn('다음 질문',thread,randomUUID()),/이전 답변/);
      const separate=randomUUID(),second=randomUUID();
      const answer=await chat('보유 종목은?',true,separate,second);
      const replay=await chat('보유 종목은?',true,separate,second);
      assert.equal(replay.id,answer.id);
      assert.equal((await get('/'+thread)).items.length,1);assert.equal((await get('/'+separate)).items.length,1);
      await client.query("UPDATE chat_messages SET as_of=now()-interval '10 minutes' WHERE id=$1",[reserve[0].turn.id]);
      assert.equal((await get('/'+thread)).items[0].status,'interrupted');
      assert.ok((await reserveTurn('이어서',thread,randomUUID())).fresh);
      const demo=await chat('체결 현황',false,separate,randomUUID());
      assert.equal(demo.id,null);assert.equal((await get('/'+separate)).items.length,1);
      assert.equal((await readThreads('/api/threads',new URLSearchParams('before=NaN'),true)).status,400);
    } finally {await db.end();}
  } finally {
    await client.query('DROP SCHEMA IF EXISTS '+namespace+' CASCADE');client.release();await pool.end();
  }
});
