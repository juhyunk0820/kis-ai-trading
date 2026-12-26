import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {replayHash} from '../src/model.ts';
import type {EvaluationCapture} from '../src/strategy.ts';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
const ns='rp_'+randomUUID().replaceAll('-','');
if(connection){
  const url=new URL(connection);
  url.searchParams.set('options','-c search_path='+ns);
  process.env.DATABASE_URL=url.href;
  process.env.APP_MODE='fixture';
}
const {inspectReplay,replayDecision,replayList}=await import('../src/quality-replay.ts');
const day='2026-12-10',market='KR',marker='plan-KR-'+day;
function sample(){
  const input={day,market,articles:[],news:[{id:'N',title:'검증 기사'}],
    inputs:[{ref:'S1',symbol:'005930',company:'시험',held:0,close:100,estimatedCashShares:10,buyAllowed:false}]};
  const pick={ref:'S1',side:'buy',quantity:3,limitPct:0,reason:'합성 제안'};
  const request={model:'test',input,instructions:'test',text:{format:{schema:{},name:'session_candidates'}}};
  const response={status:'completed',output:[{type:'message',content:[{type:'output_text',text:{picks:[pick],holds:[],holdReasons:{buy:'',sell:'보유 없음'}}}]}]};
  const event:EvaluationCapture={marker,day,market,selectedAt:'2026-12-09T23:41Z',decidedAt:'2026-12-09T23:45Z',
    strategyVersion:1,strategyHash:'example',invalidHolds:0,holdReasons:{buy:'',sell:'보유 없음'},
    call:{callId:'701',traceId:'trace',model:'test',resolvedModel:'test',promptHash:'012345678901',
      promptVersion:'session_candidates@012345678901',requestedAt:'2026-12-09T23:42Z',
      respondedAt:'2026-12-09T23:43Z',inputHash:replayHash(input)},
    inputs:[{...pick,kind:'buy',side:'buy',symbol:'005930',name:'시험',exchange:'KOSPI',closeDay:'2026-12-09',close:100,
      held:0,rank:1,buyable:null,evidence:['daily:KR:005930:2026-12-09','N'],previousClose:99,changePct:1,volume:100,
      estimatedCashShares:10,buyingPowerCheckedAt:null,price:100,effectiveQuantity:0,candidateId:null,gate:null,blocked:'risk'}]};
  return {marker,day,market:'KR' as const,event,request,response,matched:true};
}
test('재생에는 종료된 회차, 검증한 원본, 당시 자료와 원제안이 필요하다',async()=>{
  const s=sample(),at=new Date('2026-12-11T01:00Z');
  const r=inspectReplay(s,at);
  assert(r.available);
  assert.equal(r.orders,0);assert(!r.canPromote);
  assert.deepEqual(r.changes.map(v=>[v.original,v.simulated,v.quantityBefore,v.quantityAfter,v.risk]),[['buy','hold',3,0,'위험 공시']]);
  assert(!inspectReplay(s,new Date('2026-12-10T01:00Z')).available);
  assert(!inspectReplay({...s,request:null},at).available);
  assert(!inspectReplay({...s,event:null},at).available);
  assert(!inspectReplay({...s,matched:false},at).available);
  s.event.inputs[0].quantity=1;
  assert(!inspectReplay(s,at).available);
  s.event.inputs[0].quantity=3;
  s.request.input.inputs[0].held=1;
  assert(!inspectReplay(s,at).available);
  s.event.call.inputHash=replayHash(s.request.input);
  s.event.inputs[0].held=1;
  assert.equal(inspectReplay(s,at).changes[0].simulated,'sell');
  s.event.holdReasons.sell='다른 근거';
  assert(!inspectReplay(s,at).available);
  await assert.rejects(replayDecision({marker,revision:r.revision,order:true}),/회차와 자료 판/);
});

test('원본 철회 시 재생 판이 바뀌고 주문·후보·승격·모델 호출이 없다',{skip:!connection},async()=>{
  const pool=new pg.Pool({connectionString:connection});
  await pool.query('CREATE SCHEMA '+ns);
  const {db,initDb}=await import('../src/db.ts');
  try{
    await initDb();
    const s=sample();
    await db.query("INSERT INTO worker_state(key,value) VALUES('plan-KR-2026-12-09','{}')");
    await db.query("INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,'KR',$2,$3)",[marker,day,s.event]);
    await db.query("INSERT INTO ai_calls(id,role,task,model,ok,ms,trace_id,prompt_version) VALUES(701,'preopen','session_candidates','test',true,1,'trace',$1)",[s.event.call.promptVersion]);
    await db.query("INSERT INTO ai_payloads(call_id,request,response) VALUES(701,$1,$2)",[s.request,s.response]);
    await db.query("INSERT INTO prompt_versions(id,task,hash,instructions,schema) VALUES($1,'session_candidates',$2,'test','{}')",[s.event.call.promptVersion,s.event.call.promptHash]);
    await db.query("INSERT INTO research(id,title,market,summary,as_of,received_at,model_allowed) VALUES('N','검증 기사','KR','test','2026-12-09T13:00Z','2026-12-09T14:00Z',true)");
    await db.query("INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment) VALUES('KR','stock','005930','2026-12-09',1,'2026-12-09T06:30Z','2026-12-09T07:00Z',100,'kis.daily','adjusted')");
    const [ok,legacy]=await replayList();
    assert(ok.available,ok.reason);assert(!legacy.available);
    const revision=ok.revision;
    assert((await replayDecision({marker,revision})).available);
    await db.query("UPDATE research SET model_allowed=false WHERE id='N'");
    await assert.rejects(replayDecision({marker,revision}),/변경/);
    assert(!(await replayList())[0].available);
    for(const t of ['orders','candidates','ai_roles','ai_calls'])
      assert.equal((await db.query('SELECT 1 FROM '+t)).rowCount,t==='ai_calls'?1:0);
  }finally{
    await db.end();await pool.query('DROP SCHEMA '+ns+' CASCADE');await pool.end();
  }
});
