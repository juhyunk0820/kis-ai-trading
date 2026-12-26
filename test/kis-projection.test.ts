import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {accountView, recordQuoteBatch, recordBalance, type QualityQuote} from '../src/market-data.ts';

test('모의계좌 환율이 확인돼도 보유 자산 합계를 순자산이나 수익률 근거로 기록하지 않는다',()=>{
  const view=accountView({mode:'paper',receivedAt:'2026-12-24T12:00:00Z',holdings:[],
    cash:{KRW:1000,USD:1},totalNavKrw:null,exchangeRateUsdKrw:1400});
  assert.equal(view.cash,2400);
  assert.equal(view.nav,null);
  assert.match(view.note,/모의계좌/);
  assert.doesNotMatch(view.note,/환율 확인 대기/);
});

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
    await recordQuoteBatch([{...index,receivedAt:'2026-12-02T01:02:01Z',sourceTime:'2026-12-02T01:02:01Z',changePercent:-0.84}],client);
    const exact=(await client.query("SELECT source_day::text AS day,daily_change_pct::float8 AS pct FROM quotes WHERE symbol='KOSPI' ORDER BY as_of DESC LIMIT 1")).rows[0];
    assert.deepEqual(exact,{day:'2026-12-02',pct:-0.84});
    await recordBalance({mode:'paper',receivedAt:base.receivedAt,cash:{KRW:1000,USD:null},
      holdings:[],totalNavKrw:null,overseasSecuritiesKrw:42000,exchangeRateUsdKrw:null},client);
    const v = (await client.query('SELECT * FROM valuations')).rows[0];
    assert.equal(v.nav,null);assert.equal(v.cash_krw,null);
    assert.deepEqual(v.account_details.cash,{KRW:1000,USD:null});
    assert.equal(v.account_details.overseasSecuritiesKrw,42000);
  } finally { await client.query('ROLLBACK');client.release();await pool.end(); }
});
