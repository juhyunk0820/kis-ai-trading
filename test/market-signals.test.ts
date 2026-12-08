import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {detect,scoreFound,verdict,benchmarkOf,type DayBar} from '../src/market-signals.ts';

const day=(i:number)=>new Date(Date.UTC(2026,0,1)+i*86_400_000).toISOString().slice(0,10);
const series=(closes:number[],volume=(i:number)=>1000,range=0.01):DayBar[]=>closes.map((c,i)=>({day:day(i),open:c,high:c*(1+range),low:c*(1-range),close:c,volume:volume(i)}));

test('a flat base then a jump is a 20-day breakout with a volume surge, and checks show the numbers',()=>{
  const closes=[...Array(80).fill(100),110];
  const found=detect(series(closes,(i)=>i===80?5000:1000));
  const kinds=found.filter((f)=>f.i===80).map((f)=>f.kind).sort();
  assert.deepEqual(kinds,['breakout20','volume_surge']);
  const breakout=found.find((f)=>f.kind==='breakout20')!;
  assert.deepEqual(breakout.checks[0],{label:'종가',value:110,op:'>',refLabel:'직전 20일 최고가',ref:101,pass:true});
  assert.equal(breakout.checks[1].ref,1000);
});
test('moving-average crossings, RSI turns and a 20-day low are found on the day they happen',()=>{
  // Down 70 days, then up: a dead cross never happens in a pure fall, a golden cross follows the turn.
  const fall=Array.from({length:70},(_,i)=>200-i), rise=Array.from({length:60},(_,i)=>131+i*2);
  const found=detect(series([...fall,...rise],()=>1000,0));
  const golden=found.filter((f)=>f.kind==='golden_cross');
  assert.equal(golden.length,1);
  assert.ok(golden[0].i>70);
  assert.ok(found.some((f)=>f.kind==='breakdown20' && f.i<70));
  // RSI leaves the oversold zone soon after the turn and enters it again on the next steep fall.
  assert.ok(found.some((f)=>f.kind==='rsi_rebound' && f.i>=70 && f.i<80));
  const up=Array.from({length:100},(_,i)=>100+i), down=Array.from({length:10},(_,i)=>198-i*3);
  const top=detect(series([...up,...down],()=>1000,0));
  assert.ok(top.some((f)=>f.kind==='rsi_overbought' && f.i>=100));
  assert.ok(top.every((f)=>f.kind!=='high52'),'52-week highs need 250 earlier bars');
});
test('untraded days produce no signals',()=>{
  const found=detect(series([...Array(80).fill(100),110],(i)=>i<75?0:1000));
  assert.deepEqual(found,[]);
});
test('forward returns run close to close, the benchmark uses the same days and missing later bars stay null',()=>{
  const rows=series([100,101,102,103,104,105,106]);
  const index={days:rows.map((r)=>r.day),close:[1000,1000,1010,1010,1010,1010,1020]};
  const [row]=scoreFound(rows,[{kind:'breakout20',i:1,checks:[]}],index);
  assert.deepEqual(row.ret,[0.9901,4.9505,null]);
  assert.deepEqual(row.bench,[1,2,null]);
  assert.equal(row.side,'buy');
  assert.equal(benchmarkOf('KR','KOSDAQ'),'KOSDAQ');assert.equal(benchmarkOf('KR','KOSPI'),'KOSPI');assert.equal(benchmarkOf('US','NASD'),'SP500');
});
test('verdicts are action sentences and refuse small samples',()=>{
  assert.match(verdict('buy',12,60,2),/12건이라 아직/);
  assert.match(verdict('buy',200,55,0.8),/앞섰고.*만들어 볼 만/);
  assert.match(verdict('buy',200,45,-0.5),/뒤처졌습니다/);
  assert.match(verdict('sell',200,56,0.6),/줄일 근거/);
  assert.match(verdict('sell',200,40,-0.6),/손해/);
});
test('PostgreSQL market signal scan, rescans, scorecard and holding alerts',{
  skip:!process.env.TEST_EXTERNAL_DATABASE_URL,
},async()=>{
  const connection=new URL(process.env.TEST_EXTERNAL_DATABASE_URL!);
  const pool=new pg.Pool({connectionString:connection.href});
  const schema='test_msig_'+randomUUID().replaceAll('-','');
  try {
    await pool.query('CREATE SCHEMA '+schema);
    connection.searchParams.set('options','-c search_path='+schema);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./support/market-signals.mjs',import.meta.url)),schema],{
      encoding:'utf8',timeout:60_000,env:{...process.env,DATABASE_URL:connection.href,APP_MODE:'paper'},
    });
    assert.equal(result.status,0,result.stderr || result.error?.message);
  } finally {await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();}
});
