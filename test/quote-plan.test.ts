import test from 'node:test';
import assert from 'node:assert/strict';
import {quotePlan,quoteKey,QuotePolls,focusQuote,selectedQuotes} from '../src/quote-plan.ts';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import pg from 'pg';

const us=(symbol:string)=>({market:'US' as const,exchange:'NASD',symbol,name:symbol});
const empty={holdings:[],orders:[],candidates:[],watch:[]};
const open=new Date('2026-12-28T14:30:00Z');
test('열어둔 종목·미체결·보유 우선, 중복 제거, 호가 네 자리 확보, 장 종료 정리',()=>{
  const basket={...empty,orders:[us('ABC')],holdings:[us('DEF'),us('ABC')],candidates:Array.from({length:50},(_,i)=>us('T'+i))};
  const plan=quotePlan(open,basket,[us('T49')]);
  assert.deepEqual(plan.stream.slice(0,3).map(i=>i.symbol),['T49','ABC','DEF']);
  assert.equal(plan.stream.length,37);
  assert.equal(new Set(plan.stream.map(quoteKey)).size,37);
  assert.equal(plan.overflow,17);
  assert.equal(plan.targets.get('US:T48')?.open,true);
  assert.equal(plan.stream.some(i=>i.exchange==='INDEX'),false);
  const after=quotePlan(new Date('2026-12-28T21:01:00Z'),basket,[]);
  assert.equal(after.stream.length,0);
  assert.equal(after.targets.size,5);
  const kr=quotePlan(new Date('2026-12-28T00:00Z'),empty,[]);
  assert.deepEqual(kr.stream.slice(0,2).map(i=>i.symbol),['KOSPI','KOSDAQ']);
  for(let i=0;i<5;i++)focusQuote(us('X'+i),+open);
  assert.deepEqual(selectedQuotes(+open+40_000).map(i=>i.symbol),['X4','X3','X2','X1']);
  assert.equal(selectedQuotes(+open+45_000).length,0);
});

test('실제 수신이 없거나 원본이 오래된 종목만 대체 조회하며 오류·거래일은 분리한다',()=>{
  const plan=quotePlan(open,empty,[us('AAPL')]);
  const p=new QuotePolls();p.sync(plan,+open);
  const apple=plan.targets.get('US:AAPL')!;
  assert.equal(p.next(plan,+open),apple);
  p.received(apple.item,+open);
  assert.notEqual(p.next(plan,+open+29_000),apple);
  // Silence on a registered channel triggers REST. An earlier tick never resets its clock.
  p.received(apple.item,+open-60_000);
  assert.equal(p.next(plan,+open+30_000),apple);
  p.completed(apple,+open+30_000,false);
  assert.notEqual(p.next(plan,+open+31_000),apple);
  // Other overdue requests can go ahead of a retry. It must re-enter the same rotation.
  const due=[];
  for(let at=40_000;at<=48_000;at+=2000){
    const ready=p.next(plan,+open+at)!;
    due.push(ready.key);
    p.completed(ready,+open+at,true);
  }
  assert.equal(new Set(due).size,5);
  assert.ok(due.includes(apple.key));
  const closed=quotePlan(new Date(+open+7*3600_000),empty,[]);
  p.sync(closed,+open+7*3600_000);
  assert.equal(p.recent(apple.key,+open),false);
});

test('미국 지수 조회를 매번 같은 순서로 몰아 보내지 않고 일부 종목의 실패에도 순환한다',()=>{
  const plan=quotePlan(open,{...empty,watch:[us('AMD')]},[]);
  const p=new QuotePolls();p.sync(plan,+open);
  const seen=new Map<string,number[]>();
  for(let t=0;t<=120_000;t+=2000){
    const row=p.next(plan,+open+t);if(!row)continue;
    seen.set(row.key,[...seen.get(row.key)??[],t]);p.completed(row,+open+t,row.key!=='US:MSFT');
  }
  assert.equal(seen.size,plan.targets.size);
  for(const key of ['US:NASDAQ','US:SP500','US:DOW']){
    const times=seen.get(key)!;
    assert.ok(times.length>=6);
    assert.ok(times.slice(1).every((t,i)=>t-times[i]>=15_000&&t-times[i]<=20_000));
  }
});

test('구독 전체 무응답이 10분 지속되어도 네 개의 상세 창과 주문이 다른 종목의 조회를 막지 않는다',()=>{
  const plan=quotePlan(open,{orders:[us('ORDER')],holdings:[us('HELD')],watch:[us('WATCH')],candidates:[us('PICK')]},
    [us('Q1'),us('Q2'),us('Q3'),us('Q4')]);
  const p=new QuotePolls();p.sync(plan,+open);
  const seen=new Set<string>();
  for(let t=0;t<600_000;t+=2200){
    const row=p.next(plan,+open+t);
    if(!row)continue;
    seen.add(row.key);
    p.completed(row,+open+t+200,true);
  }
  for(const t of plan.targets.values())if(t.open)assert.ok(seen.has(t.key),t.key);
});

test('모의 스트림 승인·수신·미수신·종료 경로가 실제 DB와 시세 띠에 반영된다',
  {skip:!process.env.TEST_EXTERNAL_DATABASE_URL}, async()=>{
    const pool=new pg.Pool({connectionString:process.env.TEST_EXTERNAL_DATABASE_URL});
    const schema='test_feed_'+randomUUID().replaceAll('-','');
    try{
      await pool.query('CREATE SCHEMA '+schema);
      const probe=spawnSync(process.execPath,[fileURLToPath(new URL('./support/quote-feed.mjs',import.meta.url)),schema],{
        encoding:'utf8',timeout:30_000,
        env:{...process.env,APP_MODE:'paper',DATABASE_URL:process.env.TEST_EXTERNAL_DATABASE_URL,PGOPTIONS:'-c search_path='+schema},
      });
      assert.equal(probe.status,0,probe.stderr||probe.error?.message);
    }finally{
      await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
      await pool.end();
    }
  });
