import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {recordExternal} from '../src/external-orders.ts';
import type {BrokerOrder} from '../src/kis/types.ts';

const row:BrokerOrder = {market:'US',symbol:'IBM',tradingDate:'20261202',brokerOrderId:'112233',branch:'01110',
  side:'buy',orderedQuantity:3,limitPrice:221,filledQuantity:1,filledAmount:220,averageFillPrice:220,remainingQuantity:2,status:'partial'};
test('외부 계좌 기록은 날짜·체결수량 검증 후에만 DB에 접근',async () => {
  const c = {} as pg.PoolClient;
  await assert.rejects(recordExternal(c,row,'2026-12-01'),/식별/);
  await assert.rejects(recordExternal(c,{...row,filledQuantity:4},'2026-12-02'),/수량/);
});

test('PostgreSQL 외부 주문 중복방지, 누적·지연·원장 충돌 및 지점 식별', {skip:!process.env.TEST_EXTERNAL_DATABASE_URL}, async () => {
  const pool=new pg.Pool({connectionString:process.env.TEST_EXTERNAL_DATABASE_URL});
  const c=await pool.connect();
  const date='2026-12-02';
  try {
    await c.query('BEGIN');
    await c.query('CREATE TEMP TABLE orders(market text,trading_date date,broker_id text,branch text,status text,symbol text,side text,quantity numeric)');
    await c.query('CREATE TEMP TABLE journal(event_key text UNIQUE,occurred_at timestamptz,event text,detail text)');
    const schema = await readFile(new URL('../src/external-schema.sql',import.meta.url),'utf8');
    await c.query(schema.replace('CREATE TABLE','CREATE TEMP TABLE'));
    await recordExternal(c,row,date);await recordExternal(c,row,date);
    const count=async (table:'journal'|'external_order_observations')=>Number((await c.query('SELECT count(*) FROM '+table)).rows[0].count);
    assert.equal(await count('journal'),1); assert.equal(await count('external_order_observations'),1);
    await recordExternal(c,{...row,filledQuantity:3,filledAmount:658,remainingQuantity:0,status:'filled'},date);
    await recordExternal(c,row,date);
    assert.equal(await count('journal'),2);
    const stored=(await c.query('SELECT * FROM external_order_observations')).rows[0];
    assert.equal(stored.status,'filled');assert.equal(Number(stored.filled_amount),658);assert.equal(Number(stored.limit_price),221);
    await c.query("INSERT INTO orders VALUES('US',$1,NULL,NULL,'uncertain','IBM','buy',3)",[date]);
    const uncertain={...row,brokerOrderId:'0002'};
    await recordExternal(c,uncertain,date); assert.equal(await count('journal'),2);
    assert.equal((await c.query('SELECT classification FROM external_order_observations WHERE broker_id=$1',['0002'])).rows[0].classification,'unresolved');
    await c.query("UPDATE orders SET status='open',broker_id='0002',branch='01110'");
    await recordExternal(c,uncertain,date); assert.equal(await count('journal'),2);
    const missing={...row,brokerOrderId:'0003',branch:null};
    await recordExternal(c,missing,date);assert.equal(await count('journal'),2);
    await recordExternal(c,{...missing,branch:'02220'},date);assert.equal(await count('journal'),3);
    assert.equal(await count('external_order_observations'),3);
    const journal = await c.query("SELECT detail FROM journal WHERE detail LIKE '%0003%'");
    assert.match(journal.rows[0].detail,/KIS.*IBM.*1\/3주.*220 USD/);
  } finally {await c.query('ROLLBACK');c.release();await pool.end();}
});
