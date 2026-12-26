import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import type {BrokerOrder,OrderRequest} from '../src/kis/types.ts';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('AX paper replay preserves order conditions, de-duplicates approval and archives later fills', {skip:!connection}, async()=>{
  const namespace='test_ax_'+randomUUID().replaceAll('-','');
  const pool=new pg.Pool({connectionString:connection});
  const c=await pool.connect();
  try {
    await c.query('CREATE SCHEMA '+namespace);
    await c.query('SET search_path TO '+namespace);
    const url=new URL(connection!);
    url.searchParams.set('options','-c search_path='+namespace);
    process.env.DATABASE_URL=url.href;
    const {db,initDb}=await import('../src/db.ts');
    try {
      await initDb(); await initDb();
      const {seedFixture}=await import('../src/fixture.ts');
      await seedFixture();
      const {chat}=await import('../src/ax.ts');
      const {readArchive}=await import('../src/archive.ts');
      const {changeChatAction,getChatActions}=await import('../src/chat-actions.ts');
      const {processNextChatBatch,orderLabels}=await import('../src/chat-batch.ts');
      const {refreshChatReports}=await import('../src/chat-report.ts');
      const {sendIntent,reconcile}=await import('../src/execution.ts');
      const {KisOrderRejected}=await import('../src/kis/http.ts');
      await c.query('UPDATE settings SET running=true');
      const thread=randomUUID(),requestId=randomUUID();
      const ask=(question:string,id=randomUUID())=>chat(question,true,thread,id);
      for(const [question,symbol,price] of [
        ['NVDA 5주 매수해봐.','NVDA',144],['NVIDIA 주식 5주 매수해봐.','NVDA',144],['AAPL 5주 매수해봐.','AAPL',200],
        ['AAPL 346.00 USD에 5주 매수해봐.','AAPL',346],['AAPL 주식 346.00 USD에 5주 매수해봐.','AAPL',346],
      ] as const) {
        const r=await ask(question);
        const row=(await c.query('SELECT payload FROM chat_actions WHERE message_id=$1',[r.id])).rows[0];
        assert.equal(row?.payload.quantity,5,question);
        assert.equal(row?.payload.symbol,symbol,question);
        assert.equal(row?.payload.price,price,question);
        if(price===346)assert.match((await getChatActions([r.id!])).get(r.id!)!.description,/346\.00 USD/);
      }
      const question='엔비디아, 애플, AMD 주식을 5주씩 매수하고, 해외 시장 관련 평가서를 제출해봐.';
      const r=await ask(question,requestId), id=r.id!;
      assert.equal((await ask(question,requestId)).id,id);
      const action=(await getChatActions([id])).get(id)!;
      assert.equal(action.items?.length,4);
      assert.deepEqual(action.items?.map(i=>i.state),['pending','pending','pending','pending']);
      assert.ok(action.items?.[3].title.includes('미국'));
      assert.equal((await c.query("SELECT count(*)::int AS n FROM orders WHERE candidate_id LIKE 'AXB-%'")).rows[0].n,0);

      assert.equal((await changeChatAction(id,true)).status,409);
      assert.equal((await changeChatAction(id,true,undefined,[1,1])).status,409);
      const approval=await Promise.all([changeChatAction(id,true,undefined,[1,2,3,4]),changeChatAction(id,true,undefined,[1,2,3,4])]);
      assert.deepEqual(approval.map(x=>x.status),[200,200]);
      const calls:string[]=[], observed:BrokerOrder[]=[];
      const now=()=>new Date('2026-12-03T16:00:00Z');
      const gateway={
        buyableQuantity:async()=>10,
        quote:async(market:'US',symbol:string)=>({market,symbol,currency:'USD',kind:'snapshot',price:144,receivedAt:now().toISOString(),sourceTime:null}),
        order:async(o:OrderRequest)=>{
          calls.push(o.symbol);
          if(o.symbol==='AMD') throw new KisOrderRejected('APBK0001');
          const isApple=o.symbol==='AAPL', brokerOrderId=isApple?'39630':'39621',filledQuantity=isApple?2:5;
          observed.push({market:'US',symbol:o.symbol,side:o.side,tradingDate:'20261203',branch:'17',brokerOrderId,
            orderedQuantity:o.quantity,limitPrice:o.price,filledQuantity,filledAmount:filledQuantity*o.price,averageFillPrice:o.price,
            remainingQuantity:o.quantity-filledQuantity,status:isApple?'partial':'filled'});
          return {brokerOrderId:brokerOrderId.padStart(10,'0'),branch:'00017',brokerTime:null};
        },
        executions:async()=>observed,
      } as unknown as import('../src/execution.ts').ExecutionGateway;
      let history=await c.query("SELECT count(*)::int AS n FROM external_order_observations");
      assert.equal(history.rows[0].n,0);
      const work=async(candidate:string,o:import('../src/chat-batch.ts').AxOrder)=>{
        await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'test','[]','owner_chat')`,[candidate,o.market,o.symbol,o.name,o.exchange,o.day,o.side,o.quantity,o.price]);
        const status=await sendIntent(gateway,'paper',{...o,id:candidate,tradingDate:o.day},now);
        return {state:status==='submitted'?'done' as const:'failed' as const,result:status};
      };
      const jobs=await Promise.all([processNextChatBatch(work),processNextChatBatch(work)]);
      assert.equal(jobs.filter(Boolean).length,1);
      assert.deepEqual(calls,['NVDA','AAPL','AMD']);
      const report='R-AX-'+id+'-4';
      const load=async()=>(await readArchive('/api/archive/reports/'+report,new URLSearchParams(),true)).body as {body:string;kind:string};
      assert.match((await load()).body,/접수 · 체결 0\/5주/);
      assert.match((await load()).body,/AMD[\s\S]*거절 · 체결 0\/5주/);
      await reconcile(gateway,'US','2026-12-03');
      assert.equal(await refreshChatReports(orderLabels),true);
      const updated=await load();
      assert.equal(updated.kind,'ax_market');
      assert.match(updated.body,/NVDA[\s\S]*전량 체결 · 체결 5\/5주/);
      assert.match(updated.body,/AAPL[\s\S]*부분 체결 · 체결 2\/5주/);
      history=await c.query("SELECT count(*)::int AS n FROM external_order_observations");
      assert.equal(history.rows[0].n,0);
      const apple=observed.find(o=>o.symbol==='AAPL')!;
      // A previous day's history still shows the unfilled balance. It cannot
      // establish that the order is still working today.
      const prior={...gateway,paperUsOutstanding:async()=>[] as BrokerOrder[]};
      await reconcile(prior,'US','2026-12-04');
      await reconcile(prior,'US','2026-12-04');
      await refreshChatReports(orderLabels);
      assert.match((await load()).body,/AAPL[\s\S]*최종 상태 확인 필요 · 체결 2\/5주/);
      assert.equal((await c.query("SELECT count(*)::int n FROM journal WHERE event='최종 상태 확인 필요'")).rows[0].n,1);
      await reconcile({...prior,paperUsOutstanding:async()=>[apple]},'US','2026-12-04');
      await refreshChatReports(orderLabels);
      assert.match((await load()).body,/AAPL[\s\S]*부분 체결 · 체결 2\/5주/);
      apple.status='filled';apple.filledQuantity=5;apple.remainingQuantity=0;apple.filledAmount=1000;
      await reconcile(gateway,'US','2026-12-03');
      await refreshChatReports(orderLabels);
      assert.match((await load()).body,/\(AAPL\)[^\n]*전량 체결 · 체결 5\/5주/);
      assert.equal((await getChatActions([id])).get(id)?.items?.[3].reportId,report);
      assert.equal((await c.query('SELECT count(*)::int AS n FROM reports WHERE id=$1',[report])).rows[0].n,1);
      assert.equal(await processNextChatBatch(work),false);
      assert.equal(calls.length,3);

      // A US sell just after KST midnight must stay on its US exchange date.
      await c.query(`INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,broker_id,branch,trading_date)
        VALUES('prior-sell','US','XYZ','NASD','sell',5,100,'open','0016','017','2026-12-03')`);
      const sell:BrokerOrder={...apple,symbol:'XYZ',side:'sell',brokerOrderId:'16',limitPrice:100,
        status:'open',filledQuantity:0,filledAmount:0,remainingQuantity:5};
      const previousDay=async(items:BrokerOrder[],working:BrokerOrder[]|null=[])=>{
        await reconcile({...gateway,executions:async q=>q.from==='20261203'?items:[],
          paperUsOutstanding:async()=>{if(!working)throw Error('timeout');return working;}},'US','2026-12-04');
        return (await c.query("SELECT status,filled FROM orders WHERE id='prior-sell'")).rows[0];
      };
      const reason=async()=>String((await c.query("SELECT detail FROM journal WHERE order_id='prior-sell' ORDER BY id DESC LIMIT 1")).rows[0].detail);
      assert.deepEqual(await previousDay([sell,sell]),{status:'unknown',filled:0});
      assert.match(await reason(),/현재 미체결 목록에 없음/);
      assert.deepEqual(await previousDay([]),{status:'unknown',filled:0});
      assert.match(await reason(),/이력 누락/);
      await previousDay([{...sell,branch:'99'}]);
      assert.match(await reason(),/식별 정보 불일치/);
      await previousDay([sell],null);
      assert.match(await reason(),/조회 실패/);
      await previousDay([sell,{...sell,brokerOrderId:'18',originalOrderId:'00016',status:'cancelled'}]);
      assert.match(await reason(),/정정·취소/);
      assert.deepEqual(await previousDay([sell],[sell]),{status:'open',filled:0});
      const partial:BrokerOrder={...sell,filledQuantity:2,filledAmount:200,remainingQuantity:3,status:'partial'};
      assert.deepEqual(await previousDay([partial],[partial]),{status:'partial',filled:2});
      assert.deepEqual(await previousDay([partial]),{status:'unknown',filled:2});
      for(const remainingQuantity of [null,4]) {
        assert.deepEqual(await previousDay([{...partial,remainingQuantity}],[partial]),{status:'unknown',filled:2});
        assert.match(await reason(),/이력 잔량/);
      }
      assert.deepEqual(await previousDay([partial],[{...partial,status:'cancelled'}]),{status:'unknown',filled:2});
      assert.deepEqual(await previousDay([{...partial,status:'filled',filledQuantity:5,remainingQuantity:1}]),{status:'unknown',filled:2});
      assert.deepEqual(await previousDay([partial],[partial]),{status:'partial',filled:2});
      const cancelled:BrokerOrder={...partial,remainingQuantity:0,status:'cancelled'};
      assert.deepEqual(await previousDay([cancelled,cancelled]),{status:'cancelled',filled:2});
      assert.equal((await c.query("SELECT count(*)::int AS n FROM journal WHERE order_id='prior-sell' AND event='cancelled'")).rows[0].n,1);

      // The first historical lookup fails. Reconcile the other date, then stop the trading cycle.
      await c.query(`INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,broker_id,branch,trading_date,filled)
        VALUES('retry-a','US','XYZ','NASD','sell',5,100,'partial','0016','017','2026-12-01',2),
              ('retry-b','US','XYZ','NASD','sell',5,100,'partial','0016','017','2026-12-02',2)`);
      const dates:string[]=[];
      const retry=async(fail:boolean,notify:()=>void)=>reconcile({...gateway,paperUsOutstanding:async()=>[],
        executions:async q=>{
          if(q.from==='20261204')return [];
          dates.push(q.from);
          if(fail&&q.from===dates[0])throw Error('synthetic history timeout');
          return [{...sell,status:'filled',tradingDate:q.from,filledQuantity:5,remainingQuantity:0,filledAmount:500}];
        }},'US','2026-12-04',notify);
      const retries=async()=> (await c.query(`SELECT to_char(trading_date,'YYYYMMDD') AS day,status,filled FROM orders
        WHERE id IN ('retry-a','retry-b') ORDER BY trading_date`)).rows;
      let refreshes=0;
      await assert.rejects(retry(true,()=>{refreshes++;}),/과거 주문 이력 조회 실패/);
      assert.equal(dates.length,2);
      assert.deepEqual(await retries(),['20261201','20261202'].map(day=>day===dates[0]
        ?{day,status:'unknown',filled:2}:{day,status:'filled',filled:5}));
      assert.equal(refreshes,2);
      await assert.rejects(retry(true,()=>{refreshes++;}),/과거 주문 이력 조회 실패/);
      assert.equal(refreshes,2);
      assert.equal((await c.query(`SELECT count(*)::int n FROM journal WHERE order_id IN ('retry-a','retry-b')
        AND detail LIKE '%과거 거래일 주문 이력 조회 실패%'`)).rows[0].n,1);
      await retry(false,()=>{refreshes++;});
      assert.equal(refreshes,3);
      assert.deepEqual(await retries(),['20261201','20261202'].map(day=>({day,status:'filled',filled:5})));
      assert.equal(calls.length,3);
      const noSale={...gateway,balances:async()=>({mode:'paper',holdings:[{market:'US',symbol:'XYZ',availableQuantity:0}]})} as unknown as typeof gateway;
      assert.equal(await sendIntent(noSale,'paper',{id:'sell-again',market:'US',symbol:'XYZ',exchange:'NASD',side:'sell',quantity:1,price:100,tradingDate:'2026-12-03'},now),'power');
      assert.equal(calls.length,3);

      const reportOnly=await ask(question);
      assert.equal((await changeChatAction(reportOnly.id!,true,undefined,[4])).status,200);
      assert.equal(await processNextChatBatch(work),true);
      const standalone=await readArchive('/api/archive/reports/R-AX-'+reportOnly.id+'-4',new URLSearchParams(),true);
      assert.match((standalone.body as {body:string}).body,/미전송/);
      assert.equal(calls.length,3);

      const uncertain=await ask('AAPL 346.00 USD에 5주 매수하고, NVDA 5주 매수하고, 해외 시장 관련 평가서를 제출해봐.');
      await changeChatAction(uncertain.id!,true,undefined,[1,2,3]);
      gateway.order=async order=>{calls.push(order.symbol);throw new TypeError('mock response lost');};
      assert.equal(await processNextChatBatch(work),true);
      const outcome=(await getChatActions([uncertain.id!])).get(uncertain.id!)!.items!;
      assert.equal(outcome[0].orderStatus,'uncertain');
      assert.equal(outcome[1].state,'skipped');
      assert.match(outcome[1].result!,/접수 확인/);
      assert.ok(outcome[2].reportId);
      await changeChatAction(uncertain.id!,true,undefined,[1,2,3]);
      assert.equal(await processNextChatBatch(work),false);
      assert.deepEqual(calls,['NVDA','AAPL','AMD','AAPL']);
    } finally {await db.end();}
  } finally {
    await c.query('DROP SCHEMA IF EXISTS '+namespace+' CASCADE');c.release();await pool.end();
  }
});
