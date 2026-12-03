import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
if(process.argv[2]){
  // The fixture API image contains the production engine and PostgreSQL client.
  const target=process.argv[2];
  assert.match(target,/^[a-zA-Z0-9_.-]+$/);
  const source=readFileSync(new URL(import.meta.url),'utf8');
  const result=spawnSync('docker',['exec','-i',target,'node','--input-type=module','-'],{input:source,encoding:'utf8',timeout:60_000});
  process.stdout.write(result.stdout??'');process.stderr.write(result.stderr??'');process.exit(result.status??1);
}
assert.equal(process.env.APP_MODE,'fixture');
globalThis.fetch=async()=>{throw Error('External HTTP is disabled in the engine integration test');};
const schema='test_engine_'+randomUUID().replaceAll('-','');
process.env.PGOPTIONS='-c search_path='+schema;
const {db,initDb}=await import('/app/src/db.ts');
const {sendIntent,reconcile,linkReceipt}=await import('/app/src/execution.ts');
const {recordQuote,recordBalance,saveUniverse,saveHistory,scanItems}=await import('/app/src/market-data.ts');
const {runAction}=await import('/app/src/service.ts');
const {snapshot}=await import('/app/src/snapshot.ts');
const {seedFixture}=await import('/app/src/fixture.ts');
const {planSession}=await import('/app/src/strategy.ts');
const date='2026-12-03',now=()=>new Date('2026-12-03T01:10:00Z');
const instrument={market:'KR',symbol:'005930',exchange:'KOSPI',name:'삼성전자'};
let posts=0,filled=2,drop=false,amountAvailable=true;
const intent={...instrument,id:'C1',tradingDate:date,side:'buy',quantity:5,price:70000};
const gateway={
  async quote(){return {...instrument,price:70000,currency:'KRW',kind:'snapshot',receivedAt:now().toISOString(),sourceTime:null};},
  async balances(){return {mode:'paper',receivedAt:now().toISOString(),holdings:[],cash:{KRW:10000,USD:0},exchangeRateUsdKrw:null,totalNavKrw:10000};},
  async buyableQuantity(){return 8;},
  async order(){posts++;if(drop)throw Error('receipt lost');return {brokerOrderId:String(posts).padStart(4,'0'),branch:'01'};},
  async executions(){return [{...intent,tradingDate:'20261203',brokerOrderId:'0001',branch:'01',orderedQuantity:5,filledQuantity:filled,filledAmount:amountAvailable?filled*70000:null,remainingQuantity:5-filled,status:filled===5?'filled':'partial'}];}
};
try {
  await db.query('CREATE SCHEMA '+schema);await initDb();
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema);
  await saveUniverse([instrument]);await saveHistory(instrument,[{tradingDate:'20261202',close:70000,volume:500}],now());
  assert.equal((await scanItems('US',4)).length,0);
  await recordQuote(await gateway.quote());await recordBalance(await gateway.balances());
  await saveHistory(instrument,[{tradingDate:'20261201',close:69000,volume:450}],now());
  await recordBalance({...await gateway.balances(),receivedAt:new Date().toISOString(),cash:{KRW:700000,USD:0}});
  let modelCalls=0;
  const model=async(url,init)=>{
    modelCalls++;
    assert.equal(url,'https://api.openai.com/v1/responses');
    const request=JSON.parse(init.body), input=JSON.parse(request.input);
    assert.equal(request.text.format.strict,true);assert.equal(input.inputs.length,1);
    assert.equal(input.inputs[0].symbol,'005930');assert.equal(input.inputs[0].estimatedCashShares,10);
    const picks=[{ref:input.inputs[0].ref,side:'buy',quantity:4,limitPct:0,reason:'합성 일봉 두 개 확인'}];
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({picks})}]}]});
  };
  for(let i=0;i<2;i++)await planSession({apiKey:'fixture-only',model:'synthetic'},'KR',date,model);
  const picks=await db.query("SELECT quantity,price::float8 AS price,evidence FROM candidates WHERE market='KR' AND trading_date=$1",[date]);
  assert.equal(modelCalls,1);assert.equal(picks.rowCount,1);assert.equal(picks.rows[0].quantity,4);
  assert.equal(picks.rows[0].price,70000);assert.deepEqual(picks.rows[0].evidence,['daily:KR:005930:2026-12-02']);
  await db.query("UPDATE settings SET running=true");
  for(const id of ['C1','C2','C3','C4'])await db.query("INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason) VALUES($1,'KR','005930','삼성전자','KOSPI',$2,'buy',5,70000,'integration')",[id,date]);
  await db.query("UPDATE candidates SET price=69900 WHERE id='C4'");
  assert.equal(await sendIntent(gateway,'paper',intent,()=>new Date('2026-12-03T12:00Z')),'closed');
  assert.equal(await sendIntent(gateway,'live',intent,now),'blocked');
  assert.equal(await sendIntent(gateway,'paper',{...intent,quantity:4},now),'blocked');
  assert.equal(await sendIntent({...gateway,buyableQuantity:async()=>0},'paper',intent,now),'power');
  assert.equal(await sendIntent({...gateway,buyableQuantity:async()=>NaN},'paper',intent,now),'power');
  assert.equal(await sendIntent(gateway,'paper',{...intent,price:70001},now),'invalid');
  assert.equal(await sendIntent(gateway,'paper',{...intent,side:'sell',quantity:-1},now),'invalid');
  const snapshotQuote=await gateway.quote();
  for(const bad of [{receivedAt:'2026-12-02T01:00:00Z'},{receivedAt:'2026-12-03T01:11:00Z'},
                    {sourceTime:'2026-12-03T01:09:00Z'},{currency:'USD'}]){
    assert.equal(await sendIntent({...gateway,quote:async()=>({...snapshotQuote,...bad})},'paper',intent,now),'quote');
  }
  assert.equal(posts,0);
  const results=await Promise.all([sendIntent(gateway,'paper',intent,now),sendIntent(gateway,'paper',intent,now)]);
  assert.deepEqual(results.sort(),['blocked','submitted']);assert.equal(posts,1);
  await reconcile(gateway,'KR',date);await reconcile(gateway,'KR',date);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM journal WHERE event='partial'")).rows[0].n,1);
  filled=5;amountAvailable=false;await reconcile(gateway,'KR',date);
  const complete=(await db.query("SELECT filled,filled_amount FROM orders WHERE candidate_id='C1'")).rows[0];
  assert.equal(complete.filled,5);assert.equal(complete.filled_amount,null);
  amountAvailable=true;await reconcile(gateway,'KR',date);
  assert.equal(Number((await db.query("SELECT filled_amount FROM orders WHERE candidate_id='C1'")).rows[0].filled_amount),350000);
  // Simulate a stalled COMMIT after the durable intent is written. No outbound call happened.
  let checks=0;
  const stalled=()=>++checks<=4 ? now() : new Date(now().valueOf()+16000);
  const waiting={...intent,id:'C4',price:69900};
  assert.equal(await sendIntent(gateway,'paper',waiting,stalled),'quote');
  assert.equal((await db.query("SELECT status FROM orders WHERE candidate_id='C4'")).rows[0].status,'not_sent');
  assert.equal(posts,1);
  checks=0;
  const afterClose=()=>++checks<=4 ? now() : new Date('2026-12-03T07:00:00Z');
  assert.equal(await sendIntent(gateway,'paper',waiting,afterClose),'closed');assert.equal(posts,1);
  // A non-marketable buy limit may rest on the book and remains the owner-approved price.
  assert.equal(await sendIntent(gateway,'paper',waiting,now),'submitted');assert.equal(posts,2);
  assert.equal(await sendIntent(gateway,'paper',waiting,now),'blocked');
  drop=true;assert.equal(await sendIntent(gateway,'paper',{...intent,id:'C2'},now),'uncertain');
  await reconcile(gateway,'KR',date);assert.equal(await sendIntent(gateway,'paper',{...intent,id:'C3'},now),'blocked');assert.equal(posts,3);
  const unresolved=(await db.query("SELECT id FROM orders WHERE candidate_id='C2'")).rows[0].id;
  assert.equal(await linkReceipt(gateway,unresolved,'0001'),false);
  const different={...gateway,executions:async()=>[{...(await gateway.executions())[0],brokerOrderId:'0020',limitPrice:64000}]};
  assert.equal(await linkReceipt(different,unresolved,'0020'),false);
  const outcome=await runAction('/api/live-enable',{password:'fixture',confirm:true},()=>{});assert.equal(outcome.status,409);
  await seedFixture();
  const chat=await runAction('/api/ax',{question:'체결 현황'},()=>{});assert.equal(chat.status,200);assert.ok(chat.body.sources.length);
  const report=await runAction('/api/report',{},()=>{});assert.equal(report.status,201);
  assert.ok((await snapshot()).reports.some(r=>r.id===report.body.id));
  const {publishDueReports} = await import('/app/src/report-worker.ts');
  const {publishedLabReports} = await import('/app/src/report-store.ts');
  await db.query("UPDATE report_schedule_cursor SET checked_through='2026-12-02T18:00:00+09'");
  const due = new Date('2026-12-03T18:00:00+09:00');
  await publishDueReports(due,()=>{});
  await publishDueReports(due,()=>{});
  const {reports: editions} = await publishedLabReports();
  assert.deepEqual(editions.map(r=>r.kind).sort(), ['market_brief','portfolio_review','trade_review']);
  assert.ok(editions.every(r=>r.periodDate===date && r.body.length>0 && r.analysisStatus==='ready'));
  console.log('Isolated PostgreSQL passed: model planning, duplicate plan suppression, fresh quotes, session expiry, funding, concurrent sends, live gate, cumulative fills, lost receipts, AX and reports.');
}finally{await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await db.end();}
