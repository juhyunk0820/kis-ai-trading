import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {recordQuoteBatch, recordBalance, type QualityQuote} from '../src/market-data.ts';

test('PostgreSQL 시세 마이그레이션·배치·지연 자료와 통화별 계좌 원본', {skip:!process.env.TEST_EXTERNAL_DATABASE_URL}, async () => {
  const pool = new pg.Pool({connectionString:process.env.TEST_EXTERNAL_DATABASE_URL});
  const client = await pool.connect(), schema = 'quote_test_'+randomUUID().replaceAll('-','');
  const base:QualityQuote = {market:'KR',symbol:'005930',price:32000,currency:'KRW',kind:'trade',
    sourceTime:'2026-12-02T01:02:00.000Z',receivedAt:'2026-12-02T01:02:00.151Z'};
  try {
    await client.query('BEGIN');
    await client.query('CREATE SCHEMA '+schema);
    await client.query('SET LOCAL search_path TO '+schema);
    await client.query(await readFile(new URL('../src/schema.sql',import.meta.url),'utf8'));
    await client.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of) VALUES
      ('KR','005930','삼성전자',31000,'KRW','이전 배포','2026-12-02T01:01:00Z')`);
    const migrate = await readFile(new URL('../src/market-schema.sql',import.meta.url),'utf8');
    await client.query(migrate); await client.query(migrate);
    const latest = () => client.query('SELECT * FROM latest_quotes ORDER BY symbol');
    assert.equal(Number((await latest()).rows[0].price),31000);
    const ticks = [base,{...base,price:32200},{...base,price:32500}];
    await recordQuoteBatch(ticks,client);await recordQuoteBatch(ticks,client);
    assert.equal(Number((await latest()).rows[0].price),32500);
    const delayed = {...base,receivedAt:'2026-12-02T01:04:00Z',sourceTime:'2026-12-02T01:00:00Z',price:30500};
    await recordQuoteBatch([delayed],client);
    assert.equal(Number((await latest()).rows[0].price),32500);
    assert.equal((await client.query('SELECT count(*)::int AS n FROM quotes')).rows[0].n,5);
    const index={...base,symbol:'KOSPI',price:3211,currency:'POINT' as const,kind:'index' as const,sourceTime:null};
    await recordQuoteBatch([index],client);
    assert.equal((await latest()).rows[1].quality,'지수 구독');
    await recordBalance({mode:'paper',receivedAt:base.receivedAt,cash:{KRW:1000,USD:null},
      holdings:[],totalNavKrw:null,overseasSecuritiesKrw:42000,exchangeRateUsdKrw:null},client);
    const v = (await client.query('SELECT * FROM valuations')).rows[0];
    assert.equal(v.nav,null);assert.equal(v.cash_krw,null);
    assert.deepEqual(v.account_details.cash,{KRW:1000,USD:null});
    assert.equal(v.account_details.overseasSecuritiesKrw,42000);
  } finally { await client.query('ROLLBACK');client.release();await pool.end(); }
});
