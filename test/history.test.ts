import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {parseIndexDays} from '../src/kis/client.ts';
import {lastClosedSession} from '../src/chart.ts';
import {closedPrices} from '../src/price-revisions.ts';

test('price revisions need an actual calendar close, including delayed and shortened sessions',()=>{
  const kr=[{tradingDate:'20261119',open:109,close:111}];
  assert.deepEqual(closedPrices('KR',kr,new Date('2026-11-19T16:29:59+09:00')),[]);
  assert.deepEqual(closedPrices('KR',kr,new Date('2026-11-19T16:30:00+09:00')),
    [{day:'2026-11-19',open:109,close:111,session_close:'2026-11-19T07:30:00.000Z'}]);
  const us=[{tradingDate:'2026-11-27',open:null,close:103.51}];
  assert.deepEqual(closedPrices('US',us,new Date('2026-11-27T12:59:59-05:00')),[]);
  assert.deepEqual(closedPrices('US',us,new Date('2026-11-27T13:00:00-05:00')),
    [{day:'2026-11-27',open:null,close:103.51,session_close:'2026-11-27T18:00:00.000Z'}]);
});
test('unknown, closed, malformed or future sessions never become post-close prices',()=>{
  const prices=['20251201','2026-12-06','20260230','20261225','20261231','20270104','20270105']
    .map(tradingDate=>({tradingDate,open:5,close:6}));
  const now=new Date('2027-01-04T20:00:00+09:00');
  assert.deepEqual(closedPrices('KR',prices,now),[]);
  assert.deepEqual(closedPrices('KR',[{tradingDate:'20261204',open:1,close:Infinity}],now),[]);
});

test('index daily rows keep consistent OHLC, drop future and invalid days, and sort oldest first',()=>{
  const rows=[
    {stck_bsop_date:'20261204',bstp_nmix_prpr:'2510.5',bstp_nmix_oprc:'2500',bstp_nmix_hgpr:'2520',bstp_nmix_lwpr:'2495',acml_vol:'412000'},
    {stck_bsop_date:'20261203',bstp_nmix_prpr:'2490',bstp_nmix_oprc:'2500',bstp_nmix_hgpr:'2480',bstp_nmix_lwpr:'2470',acml_vol:''},
    {stck_bsop_date:'20261205',bstp_nmix_prpr:'2600'},
    {stck_bsop_date:'2026-12-02',bstp_nmix_prpr:'2400'},
    {stck_bsop_date:'20261201',bstp_nmix_prpr:'0'},
  ];
  assert.deepEqual(parseIndexDays(rows,'bstp_nmix_','20261204'),[
    {tradingDate:'20261203',open:null,high:null,low:null,close:2490,volume:null},
    {tradingDate:'20261204',open:2500,high:2520,low:2495,close:2510.5,volume:412000},
  ]);
  assert.equal(parseIndexDays([{stck_bsop_date:'20261204',ovrs_nmix_prpr:'19500.2'}],'ovrs_nmix_','20261204')[0].close,19500.2);
});
test('the last closed session skips weekends and waits for the close',()=>{
  assert.equal(lastClosedSession('KR',new Date('2026-12-05T12:00:00+09:00'))?.date,'2026-12-04');
  assert.equal(lastClosedSession('KR',new Date('2026-12-04T15:00:00+09:00'))?.date,'2026-12-03');
  assert.equal(lastClosedSession('KR',new Date('2026-12-04T15:31:00+09:00'))?.date,'2026-12-04');
});
test('PostgreSQL history backfill, index collection and database-first daily charts',{
  skip:!process.env.TEST_EXTERNAL_DATABASE_URL,
},async()=>{
  const connection=new URL(process.env.TEST_EXTERNAL_DATABASE_URL!);
  const pool=new pg.Pool({connectionString:connection.href});
  const schema='test_history_'+randomUUID().replaceAll('-','');
  try {
    await pool.query('CREATE SCHEMA '+schema);
    connection.searchParams.set('options','-c search_path='+schema);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./support/history.mjs',import.meta.url)),schema],{
      encoding:'utf8',timeout:60_000,env:{...process.env,DATABASE_URL:connection.href,APP_MODE:'paper'},
    });
    assert.equal(result.status,0,result.stderr || result.error?.message);
  } finally {await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();}
});
