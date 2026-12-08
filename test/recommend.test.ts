import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {validateRules,type Bar} from '../src/backtest.ts';
import {basketTest,choose,comboName,comboRules,combos,sinceTest,type BasketResult} from '../src/recommend.ts';

function bars(n:number,f:(i:number)=>number,start='2021-01-04'):Bar[] {
  const out:Bar[]=[], d=new Date(start+'T00:00:00Z');
  for(let i=0;out.length<n;d.setUTCDate(d.getUTCDate()+1)){ if(!(d.getUTCDay()%6))continue;
    const c=f(i++); out.push({day:d.toISOString().slice(0,10),open:c*0.995,high:c*1.01,low:c*0.99,close:c,volume:1000+(i%7)*300}); }
  return out;
}
// Steps up every 40 days with a sharp 25% fall every 200 days: breakouts catch the steps, holding takes the falls.
const stairs=(phase:number)=>(i:number)=>{const k=i+phase;const steps=Math.floor(k/40),crashes=Math.floor(k/200);return 100*Math.pow(1.08,steps)*Math.pow(0.75,crashes)*(1+0.004*Math.sin(k));};

test('every combination is a valid rule strategy with a readable name',()=>{
  assert.equal(combos.length,40);
  for(const c of combos){
    const {problems}=validateRules(comboRules('KR',c));
    assert.deepEqual(problems,[],comboName(c));
  }
  assert.equal(comboName({kind:'breakout20',filter:'trend',exit:'short'}),'20일 신고가 돌파 · 60일선 위 · 손절 5% · 익절 10% · 최대 10일');
});
test('a basket test splits train and validation, normalises curves and requires every check',()=>{
  const series=[0,7,13,21].map((p)=>bars(900,stairs(p)));
  const r=basketTest(series,comboRules('KR',{kind:'breakout20',filter:'none',exit:'short'}))!;
  assert.equal(r.symbols,4);
  assert.ok(r.from<r.split && r.split<r.to);
  assert.equal(r.train.trades+r.validate.trades,r.trades);
  assert.deepEqual([r.equity[0].s,r.equity[0].h],[100,100]);
  assert.equal(r.equity.at(-1)!.day,r.to);
  assert.equal(r.checks.length,4);
  assert.equal(r.passed,r.checks.every((c)=>c.pass));
  assert.ok(r.trades>=30,'breakouts on every step');
  // Nothing ever triggers: no trades, cannot pass.
  const none=basketTest(series,comboRules('KR',{kind:'rsi_rebound',filter:'none',exit:'short'}))!;
  assert.equal(none.passed,false);
});
test('since-promotion results count only later trades',()=>{
  const series=[bars(900,stairs(0))];
  const rules=comboRules('KR',{kind:'breakout20',filter:'none',exit:'short'});
  const all=sinceTest(series,rules,'2000-01-01')!, later=sinceTest(series,rules,series[0][700].day)!;
  assert.ok(later.trades<all.trades && later.trades>0);
  assert.equal(sinceTest(series,rules,'2099-01-01'),null);
});
test('since-promotion results start in cash: a position bought before promotion does not count',()=>{
  // Flat at 100, one breakout to 110 on bar 80 (bought on bar 81's open), then a fall to 95 that stops it out after promotion.
  const series=[bars(140,(i)=>i<80?100:i<84?110:95)];
  const rules=comboRules('KR',{kind:'breakout20',filter:'none',exit:'short'});
  const promoted=series[0][82].day;
  const r=sinceTest(series,rules,promoted)!;
  assert.equal(r.trades,0);
  assert.equal(r.returnPct,0,'the stop-out of the earlier position is not the follower\'s loss');
  assert.ok(r.holdPct<0);
});
test('choose keeps the best passing combination per signal and ranks by edge over holding',()=>{
  const res=(passed:boolean,strategy:number,hold:number)=>({passed,ratio:{strategy,hold}} as BasketResult);
  const picked=choose([
    {combo:{kind:'breakout20',filter:'none',exit:'short'},result:res(true,1,0.5)},
    {combo:{kind:'breakout20',filter:'trend',exit:'long'},result:res(true,2,0.5)},
    {combo:{kind:'golden_cross',filter:'none',exit:'trend'},result:res(true,3,0.5)},
    {combo:{kind:'high52',filter:'none',exit:'trend'},result:res(false,9,0.5)},
    {combo:{kind:'rsi_rebound',filter:'none',exit:'trend'},result:null},
  ]);
  assert.deepEqual(picked.map((p)=>[p.combo.kind,p.combo.exit,p.score]),[['golden_cross','trend',2.5],['breakout20','long',1.5]]);
});
test('PostgreSQL weekly recommendations promote, track and demote',{
  skip:!process.env.TEST_EXTERNAL_DATABASE_URL,
},async()=>{
  const connection=new URL(process.env.TEST_EXTERNAL_DATABASE_URL!);
  const pool=new pg.Pool({connectionString:connection.href});
  const schema='test_rec_'+randomUUID().replaceAll('-','');
  try {
    await pool.query('CREATE SCHEMA '+schema);
    connection.searchParams.set('options','-c search_path='+schema);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./support/recommend.mjs',import.meta.url)),schema],{
      encoding:'utf8',timeout:120_000,env:{...process.env,DATABASE_URL:connection.href,APP_MODE:'paper'},
    });
    assert.equal(result.status,0,result.stderr || result.error?.message);
  } finally {await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();}
});
