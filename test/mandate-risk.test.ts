import {skip,inDatabase} from './support/ontology.ts';
import {checkMandate,readMandate} from '../src/mandate.ts';
import {exposure} from '../src/mandate-risk.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

test('위임 검사와 위험 조회가 같은 시각의 잔고·누적 체결·외부 주문을 한 번만 반영한다',{skip},()=>inDatabase(async db=>{
  const v={as_of:new Date('2026-12-10T14:40Z'),holdings:[{market:'US' as const,symbol:'A',quantity:3,valueKrw:300000}],fx:1000,nav:5000000};
  const now=new Date('2026-12-10T14:55Z');
  const order={market:'US',symbol:'A',quantity:1,price:100,side:'buy',tradingDate:'2026-12-10'} as const;
  const limits={...await readMandate(db),maxWeightPct:10,dailyLossPct:null};
  const check=(id?:string)=>checkMandate(db,order,limits,now,id);
  const value=async()=> (await exposure(db,v,now))?.get('US:A');
  await db.query(`INSERT INTO valuations(as_of,nav,holdings,fx) VALUES ($1,5000000,$2,1000)`,[v.as_of,JSON.stringify(v.holdings)]);
  await db.query(`INSERT INTO orders(id,market,symbol,exchange,trading_date,side,quantity,price,status,created_at,updated_at,filled,filled_amount,broker_id,branch)
    VALUES('O','US','A','NASD','2026-12-10','buy',5,100,'partial','2026-12-10T14:30Z','2026-12-10T14:35Z',3,290,'02','01')`);
  assert.equal(await value(),undefined); // No balance before the first fill.
  await db.query("INSERT INTO valuations(as_of,nav,holdings) VALUES ('2026-12-10T14:25Z',5000000,'[]')");
  assert.equal(await value(),500000);
  await db.query("UPDATE valuations SET holdings=$1 WHERE as_of='2026-12-10T14:25Z'",[JSON.stringify(v.holdings)]);
  assert.equal(await value(),undefined);
  await db.query("UPDATE valuations SET holdings='[]' WHERE as_of='2026-12-10T14:25Z'");
  assert.equal((await check())?.code,'weight');
  await db.query("UPDATE orders SET status='cancelled',filled=4,filled_amount=388,updated_at='2026-12-10T14:41Z' WHERE id='O'");
  assert.equal(await value(),398000); // 1 cancelled, 1 filled for 98 USD.
  assert.equal(await check(),null);
  await db.query(`INSERT INTO external_order_observations(id,market,trading_date,symbol,side,quantity,filled,filled_amount,
    limit_price,status,classification,broker_id,branch,first_seen,last_seen)
    VALUES('E','US','2026-12-10','A','buy',5,4,388,100,'cancelled','external','2','1','2026-12-10T14:42Z','2026-12-10T14:42Z')`);
  assert.equal(await value(),398000);
  await db.query("UPDATE external_order_observations SET limit_price=110,last_seen='2026-12-10T14:42:20Z'");
  assert.equal(await value(),undefined);
  await db.query("UPDATE external_order_observations SET limit_price=100,filled_amount=399,last_seen='2026-12-10T14:42:40Z'");
  assert.equal(await value(),undefined);
  await db.query("UPDATE external_order_observations SET broker_id='99',limit_price=100,status='partial',filled=1,filled_amount=99,last_seen='2026-12-10T14:43Z'");
  assert.equal(await value(),897000);
  assert.equal((await check())?.code,'weight');
  await db.query("UPDATE external_order_observations SET classification='unresolved',last_seen='2026-12-10T14:44Z'");
  assert.equal(await value(),undefined);
  assert.equal((await check())?.code,'weight');
  await db.query("DELETE FROM external_order_observations");
  await db.query("UPDATE orders SET filled=2,filled_amount=200,updated_at='2026-12-10T14:45Z' WHERE id='O'");
  assert.equal(await value(),undefined);
  assert.equal((await check())?.code,'weight');
  await db.query("UPDATE orders SET status='filled',filled=5,filled_amount=490,updated_at='2026-12-10T14:46Z' WHERE id='O'");
  assert.equal(await value(),500000);
  const reflected={...v,as_of:new Date('2026-12-10T14:48Z'),holdings:[{...v.holdings[0],quantity:5,valueKrw:490000}]};
  assert.equal((await exposure(db,reflected,now))?.get('US:A'),490000);
  assert.equal(await exposure(db,{...reflected,account_details:{balanceStartedAt:'2026-12-10T14:45Z'}},now),null);
  assert.equal(await exposure(db,{...v,fx:null},now),null);
  await db.query("UPDATE orders SET status='sending',filled=0,filled_amount=NULL,updated_at='2026-12-10T14:49Z' WHERE id='O'");
  assert.equal((await check())?.code,'weight');
  assert.equal(await check('O'),null);
  const loss={...limits,maxWeightPct:null,dailyLossPct:5};
  const lossCheck=()=>checkMandate(db,order,loss,now);
  assert.equal((await lossCheck())?.code,'loss');
  await db.query(`INSERT INTO valuations(as_of,nav,holdings) VALUES ('2026-12-08T14:00Z',5000000,'[]'),
    ('2026-12-10T14:57Z',3000000,'[]')`);
  assert.equal((await lossCheck())?.code,'loss');
  await db.query("INSERT INTO valuations(as_of,nav,holdings) VALUES ('2026-12-09T14:59Z',5000000,'[]')");
  assert.equal(await lossCheck(),null);
  await db.query("UPDATE valuations SET nav=4750000 WHERE as_of=$1",[v.as_of]);
  assert.equal((await lossCheck())?.code,'loss');
  await db.query("DELETE FROM valuations WHERE as_of BETWEEN '2026-12-10T14:00Z' AND $1",[v.as_of]);
  assert.equal((await lossCheck())?.code,'loss');
  assert.equal(await checkMandate(db,{...order,side:'sell'},loss,now),null);
}));
