import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {parseIndexDays} from '../src/kis/client.ts';
import {lastClosedSession} from '../src/chart.ts';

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
