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

      // The migrated and new conversation UIs both post to this same owner action.
      const {seedFixture}=await import('../src/fixture.ts');
      const {runAction}=await import('../src/service.ts');
      await seedFixture();
      await client.query("INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','SKHY','NASD','SK하이닉스(ADR)')");
      const orderCount=async()=>(await client.query('SELECT count(*)::int AS n FROM orders')).rows[0].n;
      const beforeOrders=await orderCount();
      for (const id of ['previous-messages',randomUUID()]) {
        for (const [question,symbol,quantity] of [
          ['하이닉스 1주 매수해봐.','000660',1],
          ['삼성전자(005930) 5개만 매수해봐.','005930',5],
        ] as const) {
          const requestId=randomUUID();
          const reply=await runAction('/api/ax',{question,threadId:id,requestId},()=>{},true);
          assert.equal(reply.status,200);
          const proposal=await client.query(`SELECT a.status,a.payload,a.description FROM chat_actions a JOIN chat_messages m ON m.id=a.message_id
            WHERE m.thread_id=$1 AND m.request_id=$2`,[id,requestId]);
          assert.equal(proposal.rowCount,1);
          const {status,payload,description}=proposal.rows[0];
          assert.equal(status,'pending');
          assert.equal(payload.market,'KR');assert.equal(payload.symbol,symbol);
          assert.equal(payload.quantity,quantity);assert.equal(payload.side,'buy');
          assert.ok(description.includes(symbol) && description.includes(quantity+'주'));
        }
      }
      for (const question of ['하이닉스(005930) 1주 매수해봐.','삼성전자(000660) 5개 매수해봐.']) {
        const requestId=randomUUID();
        const reply=await runAction('/api/ax',{question,threadId:separate,requestId},()=>{},true);
        assert.equal(reply.status,200);
        const result=await client.query(`SELECT a.message_id FROM chat_actions a JOIN chat_messages m ON m.id=a.message_id
          WHERE m.request_id=$1`,[requestId]);
        assert.equal(result.rowCount,0);
      }
      assert.equal(await orderCount(),beforeOrders);

      // A stop card can come from either the command parser or the AX tool. Never infer from text.
      const {getChatActions}=await import('../src/chat-actions.ts');
      const controls=(change:string)=>({kind:'action',name:'controls_change',input:{change,pin:'private'},moneyMoving:false});
      const cards=[{kind:'pause'}, {kind:'halt'}, controls('pause'), controls('halt'), {kind:'resume'},
        controls('unhalt'), {...controls('pause'),name:'order_place'}, {...controls('halt'),moneyMoving:true},
        {kind:'halt'}, {kind:'pause'}];
      await client.query(`INSERT INTO chat_actions(message_id,account_mode,title,description,confirm_label,payload,expires_at)
        SELECT n,'fixture','비상 정지','설명','승인',p,now()+CASE WHEN n=9 THEN interval '-1 minute' ELSE interval '1 minute' END
        FROM jsonb_array_elements($1) WITH ORDINALITY AS cards(p,n)`,[JSON.stringify(cards)]);
      await client.query("INSERT INTO chat_action_items(message_id,seq,title,description,state) VALUES(10,1,'혼합','설명','pending')");
      const ids=cards.map((_,index)=>String(index+1));
      const actions=await getChatActions(ids);
      assert.equal(actions.size,cards.length);
      assert.deepEqual(ids.map(id=>actions.get(id)?.stopControl),['pause','halt','pause','halt',...Array(6).fill(undefined)]);
      assert.doesNotMatch(JSON.stringify([...actions.values()]),/private|payload|controls_change/);
    } finally {await db.end();}
  } finally {
    await client.query('DROP SCHEMA IF EXISTS '+namespace+' CASCADE');client.release();await pool.end();
  }
});
