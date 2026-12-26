import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('평가 도구를 쓴 답과 그 후속 대화는 인용 없이도 RAG와 MCP에 공개하지 않는다', {skip:!connection}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'evaluation-chat-'));
  const schema = 'test_evaluation_chat_' + randomUUID().replaceAll('-','');
  const admin = new pg.Client({connectionString:connection});
  await admin.connect();
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(connection!);
  url.searchParams.set('options','-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APP_MODE = 'fixture';
  process.env.DATA_DIR = dir;
  const {db,initDb} = await import('../src/db.ts');
  try {
    assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema);
    await initDb();
    const {syntheticEvaluation} = await import('../src/evaluation-fixture.ts');
    const {linkOutcomes,scoreOutcomes} = await import('../src/evaluation.ts');
    const {publishEvaluation} = await import('../src/evaluation-store.ts');
    const data = syntheticEvaluation();
    await publishEvaluation(join(dir,'evaluations','fixture'),data,scoreOutcomes(data,linkOutcomes(data)));
    const {supervise} = await import('../src/ax-supervisor.ts');
    const {readThreads,reserveTurn} = await import('../src/chat-threads.ts');
    const {handleMcp} = await import('../src/mcp.ts');
    const {indexTick,searchKnowledge} = await import('../src/knowledge.ts');
    const threadId = randomUUID();
    const answer = (id:string,text:string) => db.query(`UPDATE chat_messages SET status='answered',answer=$2,
      sources='[]',as_of=now()-interval '1 hour' WHERE id=$1`,[id,text]);
    const before = (await reserveTurn('일반 질문',threadId,randomUUID())).turn;
    await answer(before.id,'일반문장');
    const first = (await reserveTurn('내 판단 성과',threadId,randomUUID())).turn;
    const ask = async (messageId:string, success:boolean) => {
      let calls = 0;
      const reply = await supervise({model:'fake',apiKey:'fake'},'ax_answer',{},'',{}, {threadId,messageId}, async (_,init) => {
        calls++;
        if (calls===1) return Response.json({status:'completed',output:[
          {type:'function_call',call_id:'eval',name:'evaluations_review',arguments:'{"symbol":"AAPL"}'}]});
        const tool = JSON.parse(JSON.parse(String(init?.body)).input.at(-1).output);
        if (success) assert.equal(tool.result.records[0].symbol,'AAPL');
        else assert.ok(tool.error || tool.result?.error);
        return Response.json({status:'completed',output:[
          {type:'message',content:[{type:'output_text',text:'{"answer":"평가비공개","evidence":[]}'}]}]});
      });
      assert.equal(calls,2);
      return reply.out.answer;
    };
    await answer(first.id,await ask(first.id,true));
    const next = (await reserveTurn('앞 답변 요약',threadId,randomUUID())).turn;
    await answer(next.id,'후속비공개');
    const separate = (await reserveTurn('다른 스레드',randomUUID(),randomUUID())).turn;
    await answer(separate.id,'일반문장');
    await ask(separate.id,false); // no valid pending turn in the supplied thread
    const history = await readThreads('/api/threads/'+threadId,new URLSearchParams(),true);
    assert.match(JSON.stringify(history.body),/평가비공개/);
    assert.match(JSON.stringify(history.body),/후속비공개/);
    assert.equal((await readThreads('/api/threads/'+threadId,new URLSearchParams(),false)).status,403);
    await indexTick(null);
    const hits = await searchKnowledge({query:'일반문장',kinds:['chat']});
    assert.deepEqual(hits.map(h=>h.ref).sort(),['chat:'+before.id,'chat:'+separate.id].sort());
    assert.deepEqual(await searchKnowledge({query:'비공개',kinds:['chat']}),[]);
    assert.equal((await db.query("SELECT 1 FROM kb_docs WHERE kind='chat'")).rowCount,2);
    const rpc = async (id:string) => {
      const client = {id:'1',name:'test',scope:'read'} as const;
      const request = (method:string,params:unknown) => handleMcp({jsonrpc:'2.0',id:1,method,params},client);
      return [
        JSON.stringify(await request('resources/read',{uri:'kis://entity/chat:'+id})),
        JSON.stringify(await request('tools/call',{name:'entity_get',arguments:{ref:'chat:'+id}})),
      ];
    };
    for (const id of [first.id,next.id]) for (const text of await rpc(id)) assert.doesNotMatch(text,/비공개/);
    for (const id of [before.id,separate.id]) for (const text of await rpc(id)) assert.match(text,/일반문장/);
  } finally {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
    await rm(dir,{recursive:true,force:true});
  }
});
