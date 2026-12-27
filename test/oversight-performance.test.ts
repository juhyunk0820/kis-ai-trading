import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {after,test} from 'node:test';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';
import {linkOutcomes,scoreOutcomes} from '../src/evaluation.ts';
import {publishEvaluation} from '../src/evaluation-store.ts';
import type {PortfolioInput} from '../src/evaluation-portfolio.ts';
import type {Reader} from '../src/ontology.ts';
import {inDatabase,skip} from './support/ontology.ts';

const workspace=mkdtempDisposableSync(join(tmpdir(),'kis-oversight-'));
const prior=process.env.DATA_DIR;
process.env.DATA_DIR=workspace.path;
const {performanceReview}=await import('../src/oversight-performance.ts');
after(()=>{
  if(prior===undefined)delete process.env.DATA_DIR;
  else process.env.DATA_DIR=prior;
  workspace.remove();
});
let n=0;
const next=()=>{
  const input=syntheticEvaluation();
  input.asOf=new Date(Date.parse(input.asOf)+60_000*++n).toISOString();
  return input;
};
async function publish(input:ReturnType<typeof next>){
  await publishEvaluation(join(workspace.path,'evaluations','fixture'),input,scoreOutcomes(input,linkOutcomes(input)));
  return new Date(input.asOf);
}
const nav=(day:string,value:number):PortfolioInput[number]=>({
  day,navKrw:value,externalKrw:0,flowAtEnd:null,usdExposure:false,fx:null,fxSource:null,costsIncluded:true,riskFreeDaily:null,
});
const mock=(portfolio:PortfolioInput=[],usd:number|null=0.125):Reader=>({
  async query(sql:string,params:unknown[]){
    if(sql.includes('ontology_scope'))return {rows:[{binding:'fixture'}]};
    if(sql.includes('ai_calls')){
      const runs=JSON.parse(String(params[0]));
      assert.equal(runs.length,2); // Four stock rows plus two market holds are just two calls.
      return {rows:[{matched:2,priced:usd===null?1:2,usd:usd??0.125}]};
    }
    assert.match(sql,/FROM valuations/);
    return {rows:portfolio};
  },
} as unknown as Reader);
type Rows=Awaited<ReturnType<typeof performanceReview>>;
function line(rows:Rows,label:string){
  const entry=rows.find(r=>r.label===label);
  assert(entry,label);
  return entry;
}

test('no verified publication or a future-only cutoff never triggers a calculation or a portfolio read',async()=>{
  const c={query(){throw Error('unexpected query');}} as unknown as Reader;
  assert.equal((await performanceReview(c,new Date()))[0].state,'pending');
  const now=await publish(next());
  assert.equal((await performanceReview(c,new Date(+now-1)))[0].value,'미확인');
});

test('direction includes scored proposals, cancelled partial fills count once and sale loss is pre-cost USD',async()=>{
  const rows=await performanceReview(mock(),await publish(next()));
  assert.equal(line(rows,'미국 방향 · 1거래일').value,'1.00%p');
  assert.equal(line(rows,'미국 방향 · 5거래일').value,'5.50%p');
  assert.equal(line(rows,'미국 방향 · 20거래일').value,'1.00%p');
  assert.match(line(rows,'미국 방향 · 5거래일').note,/S&P 500.*표본 2\/2.*체결가 기준/);
  assert.match(line(rows,'국내 방향 · 5거래일').note,/KOSPI·KOSDAQ/);
  assert.equal(line(rows,'국내 방향 · 5거래일').value,'미확인');
  assert.equal(line(rows,'미국 주문 체결').value,'전량 1 · 부분 1건');
  assert.equal(line(rows,'미국 매도 실현손익').value,'-26 USD');
  assert.match(line(rows,'미국 매도 실현손익').note,/비용 차감 전/);
  assert.equal(line(rows,'계좌 전체 순손익').value,'미확인');
  assert.equal(line(rows,'장전 AI 호출 비용').value,'0.125000 USD');
});

test('unknown holdings basis and unpriced calls never become zero, unfilled buys have no fill mark',async()=>{
  const x=next();
  Object.assign(x.orders[0],{filled:0,amount:null,status:'open'});
  x.orders[1].basis=null;
  const rows=await performanceReview(mock([],null),await publish(x));
  assert.match(line(rows,'미국 주문 체결').note,/미체결 1/);
  assert.match(line(rows,'미국 방향 · 5거래일').note,/표본 2\/2.*체결가 기준 .*\(1건\)/);
  assert.equal(line(rows,'미국 매도 실현손익').value,'미확인');
  const cost=line(rows,'장전 AI 호출 비용');
  assert.equal(cost.value,'미확인');
  assert.match(cost.note,/1\/2회/);
});

test('exclude directed orders and missing benchmarks, never infer proceeds from an uncertain receipt',async()=>{
  const x=next();
  x.orders[0].directed=true;
  x.orders[1].receipt=false;
  x.prices=x.prices.filter(p=>p.symbol!=='SP500');
  const rows=await performanceReview(mock(),await publish(x));
  const direction=line(rows,'미국 방향 · 1거래일');
  assert.equal(direction.value,'미확인');
  assert.match(direction.note,/표본 0\/1.*미확인 1/);
  assert.equal(line(rows,'미국 주문 체결').state,'warning');
  assert.equal(line(rows,'미국 매도 실현손익').value,'미확인');
});

test('NAV includes USD already, deduct only verified external flows and never subtract AI cost',async()=>{
  const x=next();
  const first={...nav('2026-12-01',1000),usdExposure:true,fx:1300,fxSource:'KIS'};
  x.portfolio=[first,{...first,day:'2026-12-02',navKrw:1400,externalKrw:500,flowAtEnd:true,fx:1400},
    {...first,day:'2026-12-03',navKrw:1480,externalKrw:-200,flowAtEnd:true,fx:1380}];
  const now=await publish(x);
  const rows=await performanceReview(mock(x.portfolio),now);
  assert.equal(line(rows,'계좌 전체 순손익').value,'180원');
  assert.match(line(rows,'계좌 전체 순손익').note,/8.00%/);
  assert.equal(line(rows,'최대 낙폭').value,'-10.00%');
  assert.equal(line(rows,'거래비용').state,'ok');
  assert.equal(line(rows,'외부 순입출금').value,'300원');
  assert.equal(line(rows,'원·달러 환율').value,'1,380원');
  const mismatch=await performanceReview(mock([]),now);
  assert.equal(line(mismatch,'계좌 순손익·최대 낙폭').state,'warning');
});

test('unconfirmed costs, FX or end-of-day flows independently suppress net profit and drawdown',async()=>{
  for(const [label,edit] of [
    ['거래비용',{costsIncluded:null}],['원·달러 환율',{usdExposure:true}],['외부 순입출금',{externalKrw:10}],
  ] as const){
    const x=next();
    x.portfolio=[nav('2026-12-01',1000),{...nav('2026-12-02',1155),...edit}];
    const rows=await performanceReview(mock(x.portfolio),await publish(x));
    assert.equal(line(rows,label).value,'미확인');
    assert.equal(line(rows,'계좌 전체 순손익').value,'미확인');
    assert.equal(line(rows,'최대 낙폭').value,'미확인');
  }
});

test('read-only PostgreSQL scope verification, NAV and missing-call query',{skip},async()=>{
  const now=await publish(next());
  await inDatabase(async db=>{
    const c=await db.connect();
    try{
      await c.query('BEGIN READ ONLY');
      const rows=await performanceReview(c,now);
      assert.equal(line(rows,'계좌 전체 순손익').value,'미확인');
      assert.equal(line(rows,'장전 AI 호출 비용').value,'미확인');
    }finally{
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
