import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('paper owner corrections bind to scope + last KST valuation, are append-only, and never change order capacity',
  {skip:!connection},async()=>{
  const ns='nav_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:connection});
  const dir=mkdtempDisposableSync(join(tmpdir(),'kis-nav-'));
  const account=(account:string)=>writeFileSync(join(dir.path,'credentials.json'),
    JSON.stringify({mode:'paper',kis:{account,product:'01'}}));
  account('fixture-one');
  const url=new URL(connection!);url.searchParams.set('options','-c search_path='+ns);
  process.env.APP_MODE='paper';process.env.DATA_DIR=dir.path;process.env.DATABASE_URL=url.href;
  const {db,initDb}=await import('../src/db.ts');
  const {bindScope}=await import('../src/ontology.ts');
  const {navApi}=await import('../src/nav-api.ts');
  const {loadPortfolio}=await import('../src/evaluation-nav.ts');
  const {evaluatePortfolio}=await import('../src/evaluation-portfolio.ts');
  const {snapshotForEvaluation}=await import('../src/evaluation-snapshot.ts');
  const {scoreOutcomes,linkOutcomes}=await import('../src/evaluation.ts');
  const get=async(day:string|null=null)=>{
    const x=await navApi(db,true,'GET',day,null);
    if('error' in x.body)throw Error(x.body.error);
    assert('history' in x.body && x.body.history);
    return x.body;
  };
  const post=(data:object)=>navApi(db,true,'POST',null,data);
  try{
    await admin.query('CREATE SCHEMA '+ns);
    await initDb();await initDb();
    const scope=await bindScope(db,true);
    assert.equal((await navApi(db,false,'POST',null,{})).status,403);
    assert.equal((await navApi(db,true,'DELETE',null,{})).status,405);
    assert.equal((await navApi(db,true,'GET','2026-02-30',null)).status,400);
    assert.equal((await get()).day,null);
    await db.query(`INSERT INTO valuations(as_of,holdings,account_details) VALUES
      ('2026-01-01T14:30Z','[]','{"mode":"paper","cash":{"USD":0},"overseasSecuritiesKrw":0}'),
      ('2026-01-02T13:30Z','[]',NULL),('2026-01-02T14:30Z','[]',NULL),
      (clock_timestamp(),'[]',NULL)`);
    const first=await get('2026-01-01'),last=await get();
    assert.equal(first.next,last.day);assert.equal(last.previous,first.day);
    assert.equal(last.valuation?.at.slice(0,16),'2026-01-02T14:30');
    assert.equal((await get('2025-12-31')).valuation,null);
    const base={day:first.day,valuationAt:first.valuation!.at,expectedRevision:0,confirmed:true,
      navKrw:1000,feesKrw:0,taxKrw:0,outstandingKrw:0,depositKrw:0,withdrawalKrw:0,timing:'none',usdExposure:false,fx:null};
    assert.equal((await post({...base,confirmed:false})).status,400);
    assert.equal((await post({...base,fx:1300})).status,422);
    assert.equal((await post({...base,feesKrw:null})).status,422);
    assert.equal((await post({...base,valuationAt:last.valuation!.at})).status,409);
    assert.equal((await post(base)).status,200);
    assert.equal(last.valuation!.previousAt,first.valuation!.at);
    const next={...base,day:last.day,valuationAt:last.valuation!.at,previousAt:first.valuation!.at,navKrw:1405,feesKrw:8,
      taxKrw:2,outstandingKrw:5,depositKrw:505,withdrawalKrw:5,timing:'end'};
    assert.equal((await post({...next,previousAt:null})).status,409);
    const writes=await Promise.all([post(next),post(next)]);
    assert.deepEqual(writes.map(w=>w.status).sort(),[200,409]);
    const result=await get();
    assert.equal(result.revision,1);
    assert.equal(result.period?.netPnlKrw,-100);
    assert.ok(Math.abs(result.period!.returnPct!+10)<1e-9);
    const cutoff=(await db.query('SELECT clock_timestamp()::text AS t')).rows[0].t;
    const edit={...next,expectedRevision:1,feesKrw:12,outstandingKrw:9};
    assert.equal((await post(edit)).status,200);
    const updated=await get();
    assert.deepEqual(updated.history.map(h=>h.feesKrw),[12,8]);
    assert.equal(updated.period?.netPnlKrw,-104);
    const old=await loadPortfolio(db,cutoff,scope);
    assert.equal(old[1].review?.revision,1);
    const snapshot=await snapshotForEvaluation(db,'paper');
    const scored=scoreOutcomes(snapshot,linkOutcomes(snapshot));
    assert.notEqual(scored.portfolio.reviewKey,evaluatePortfolio(old).reviewKey);
    assert.ok(Math.abs(scored.portfolio.returnPct!+10.4)<1e-9);
    assert.equal(scored.portfolio.reviewed?.netPnlKrw,-104);
    assert.equal(scored.portfolio.reviewed?.feesKrw,12);
    assert.equal(scored.portfolio.reviewed?.taxKrw,2);
    assert.equal(JSON.stringify(scored).includes('fixture-one'),false);
    assert.equal((await db.query('SELECT FROM valuations WHERE nav IS NOT NULL')).rowCount,0);
    for(const table of ['returns_ledger','orders','report_cash_flow_reviews'])
      assert.equal((await db.query('SELECT FROM '+table)).rowCount,0);
    await assert.rejects(db.query('DELETE FROM daily_nav_reviews'),/Append/);
    assert.equal((await post({...edit,expectedRevision:2,timing:'intraday'})).status,200);
    assert.equal((await get()).period?.returnPct,null);
    await db.query("INSERT INTO valuations(as_of,holdings) VALUES ('2026-01-01T14:45Z','[]')");
    assert.equal((await get()).history.length,0);
    assert.equal((await post({...edit,expectedRevision:3})).status,409);
    await db.query("INSERT INTO valuations(as_of,holdings) VALUES ('2026-01-02T14:35Z','[]')");
    const late=await get();
    assert.equal(late.history.length,0);
    assert.equal(late.period?.netPnlKrw,null);
    assert.equal((await post({...edit,expectedRevision:3})).status,409);
    assert.equal((await loadPortfolio(db,cutoff,scope))[1].review?.revision,1);
    // Existing days (including ones with stale revisions) never enter the batch.
    await db.query("INSERT INTO valuations(as_of,holdings) VALUES ('2026-01-03T14:35Z','[]'),('2026-01-04T14:35Z','[]')");
    const batch=(body?:object)=>navApi(db,true,body?'POST':'GET','2026-01-04',body,true);
    const template=(await batch()).body;
    assert('rows' in template && template.rows);
    assert.deepEqual(template.rows.map(r=>r.day),['2026-01-03','2026-01-04']);
    const rows=template.rows.map(({day,valuationAt,previousAt,key})=>({...base,day,valuationAt,previousAt,key}));
    assert.equal((await batch({confirmed:true,rows:[rows[0],{...rows[1],feesKrw:null}]})).status,422);
    assert.equal((await get()).revision,0);
    assert.equal((await get('2026-01-03')).revision,0);
    assert.deepEqual((await batch({confirmed:true,rows})).body,{saved:2});
    assert.equal((await batch({confirmed:true,rows})).status,409);
    assert.equal((await get('2026-01-03')).revision,1);
    account('different');
    assert.equal((await navApi(db,true,'GET',null,null)).status,409);
  }finally{
    await db.end();await admin.query('DROP SCHEMA '+ns+' CASCADE');await admin.end();dir.remove();
  }
});
