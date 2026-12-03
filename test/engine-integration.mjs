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
const schema='test_engine_'+randomUUID().replaceAll('-','');
process.env.PGOPTIONS='-c search_path='+schema;
const {db,initDb}=await import('/app/src/db.ts');
const {sendIntent,reconcile}=await import('/app/src/execution.ts');
const {recordQuote,recordBalance,saveUniverse,saveHistory,scanItems}=await import('/app/src/market-data.ts');
const {runAction}=await import('/app/src/service.ts');
const {snapshot}=await import('/app/src/snapshot.ts');
const {seedFixture}=await import('/app/src/fixture.ts');
const date='2026-12-03',now=()=>new Date('2026-12-03T01:10:00Z');
const instrument={market:'KR',symbol:'005930',exchange:'KOSPI',name:'삼성전자'};
let posts=0,filled=2,drop=false;
const intent={...instrument,id:'C1',tradingDate:date,side:'buy',quantity:5,price:70000};
const gateway={
  async quote(){return {...instrument,price:70000,currency:'KRW',kind:'snapshot',receivedAt:now().toISOString(),sourceTime:null};},
  async balances(){return {mode:'paper',receivedAt:now().toISOString(),holdings:[],cash:{KRW:10000,USD:0},exchangeRateUsdKrw:null,totalNavKrw:10000};},
  async buyableQuantity(){return 8;},
  async order(){posts++;if(drop)throw Error('receipt lost');return {brokerOrderId:'0001',branch:'01'};},
  async executions(){return [{...intent,tradingDate:'20261203',brokerOrderId:'0001',branch:'01',orderedQuantity:5,filledQuantity:filled,filledAmount:filled*70000,remainingQuantity:5-filled,status:filled===5?'filled':'partial'}];}
};
try {
  await db.query('CREATE SCHEMA '+schema);await initDb();
  assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema);
  await saveUniverse([instrument]);await saveHistory(instrument,[{tradingDate:'20261202',close:70000,volume:500}],now());
  assert.equal((await scanItems('US',4)).length,0);
  await recordQuote(await gateway.quote());await recordBalance(await gateway.balances());
  await db.query("UPDATE settings SET running=true");
  for(const id of ['C1','C2','C3'])await db.query("INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason) VALUES($1,'KR','005930','삼성전자','KOSPI',$2,'buy',5,70000,'integration')",[id,date]);
  assert.equal(await sendIntent(gateway,'paper',intent,()=>new Date('2026-12-03T12:00Z')),'closed');
  assert.equal(await sendIntent(gateway,'live',intent,now),'blocked');
  assert.equal(await sendIntent({...gateway,buyableQuantity:async()=>0},'paper',intent,now),'power');
  const results=await Promise.all([sendIntent(gateway,'paper',intent,now),sendIntent(gateway,'paper',intent,now)]);
  assert.deepEqual(results.sort(),['blocked','submitted']);assert.equal(posts,1);
  await reconcile(gateway,'KR',date);await reconcile(gateway,'KR',date);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM journal WHERE event='partial'")).rows[0].n,1);
  filled=5;await reconcile(gateway,'KR',date);
  assert.equal((await db.query("SELECT filled,status FROM orders WHERE candidate_id='C1'")).rows[0].filled,5);
  drop=true;assert.equal(await sendIntent(gateway,'paper',{...intent,id:'C2'},now),'uncertain');
  await reconcile(gateway,'KR',date);assert.equal(await sendIntent(gateway,'paper',{...intent,id:'C3'},now),'blocked');assert.equal(posts,2);
  const outcome=await runAction('/api/live-enable',{password:'fixture',confirm:true},()=>{});assert.equal(outcome.status,409);
  await seedFixture();
  const chat=await runAction('/api/ax',{question:'체결 현황'},()=>{});assert.equal(chat.status,200);assert.ok(chat.body.sources.length);
  const report=await runAction('/api/report',{},()=>{});assert.equal(report.status,201);
  assert.ok((await snapshot()).reports.some(r=>r.id===report.body.id));
  console.log('Isolated PostgreSQL passed: feed, session, funding, concurrent sends, live gate, partial/final fills, lost receipt, AX and report persistence.');
}finally{await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await db.end();}
