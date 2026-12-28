import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {graphDocs} from '../src/graph-docs.ts';
import type {Target} from '../src/graph-target.ts';
import {syncIdentities} from '../src/ontology-identity.ts';
import {syncEditions} from '../src/ontology-editions.ts';
import {indexTick} from '../src/knowledge.ts';

test('graph evidence follows exact stock and edition clocks, RRF and present withdrawal in a read-only transaction',{skip},()=>inDatabase(async db=>{
  // Parallel test schemas share the worker's database-wide try-lock. Wait for it
  // in the fixture transaction so a skipped sync cannot look like stale evidence.
  async function syncFixture(expected:number){
    const client=await db.connect();
    try {
      await client.query("BEGIN; SET LOCAL lock_timeout='3s'; SELECT pg_advisory_xact_lock(4172537)");
      assert.equal(await syncIdentities(client),expected);
      await client.query('COMMIT');
    } catch(e){
      await client.query('ROLLBACK');
      throw e;
    } finally {client.release();}
  }
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES
    ('US','NVDA','NASD','엔비디아'),('US','AMD','NASD','AMD');
    INSERT INTO research(id,market,title,summary,as_of,model_allowed,source_url) VALUES
    ('SBH-A','WORLD','NVDA NVDA 상승','반도체 기사',now()-interval '1 day',true,'https://example.org/a'),
    ('SBH-B','US','NVDA 하락','반도체 반론',now()-interval '2 days',true,'https://example.org/b'),
    ('SBH-C','US','원자재','구리',now()-interval '1 hour',true,'https://example.org/c'),
    ('SBH-D','KR','국내 반도체','반도체',now()-interval '1 day',true,'https://example.org/d'),
    ('SBH-E','US','NVDA 반도체','유료',now(),false,'https://example.org/e'),
    ('SBH-F','US','NVDA 반도체','미래',now()+interval '1 day',true,'https://example.org/f');
    INSERT INTO reports(id,title,body,as_of) VALUES ('R','NVDA','NVDA 반도체 재인용',now())`);
  await syncFixture(2);
  await indexTick(null);
  const earlier=new Date();
  await db.query('SELECT pg_sleep(0.02)');
  await syncEditions(db);
  const target=(symbols:string[],question='반도체'):Target=>({market:'US',day:'2023-12-29',at:new Date(),
    anchor:null,question,symbols,purpose:'graph_read'});
  const now=()=>new Date();
  const ids=(rows:Awaited<ReturnType<typeof graphDocs>>)=>rows.map(r=>r.source).sort();
  const exact=()=>target(['NVDA'],'무관한 검색어');
  await db.query('SELECT pg_sleep(0.02)');
  assert.deepEqual(await graphDocs(db,exact(),earlier),[]);
  const oldCutoff=now();
  const c=await db.connect();
  try{
    await c.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await c.query("SET LOCAL statement_timeout='1500ms'");
    const linked=await graphDocs(c,exact(),oldCutoff);
    assert.deepEqual(ids(linked),['news:SBH-A','news:SBH-B']);
    assert(linked.every(d=>d.edition.startsWith('edition:')&&d.root.startsWith('sbh:')&&d.symbol==='NVDA'&&
      d.relation==='mention'&&d.locator&&Date.parse(d.linkAt)<=+oldCutoff));
    assert.deepEqual(await graphDocs(c,target(['AMD']),oldCutoff),[]);
    assert.deepEqual(ids(await graphDocs(c,target([]),oldCutoff)),['news:SBH-A','news:SBH-B']);
    assert.deepEqual(ids(await graphDocs(c,target([]),oldCutoff,[NaN])),['news:SBH-A','news:SBH-B']);
    assert.deepEqual((await graphDocs(c,target([],'구리'),oldCutoff)).map(d=>d.symbol),['']);
    assert.deepEqual(ids(await graphDocs(c,{...target([],''),purpose:'market_brief'},oldCutoff)),
      ['news:SBH-A','news:SBH-B','news:SBH-C']);
  }finally{await c.query('ROLLBACK');c.release()}
  if((await db.query(`SELECT FROM pg_attribute WHERE attrelid='kb_chunks'::regclass AND attname='embedding'`)).rowCount){
    const vector=[1,...Array(1535).fill(0)];
    await db.query(`UPDATE kb_chunks SET embedding=$1::public.vector,embedded_at=clock_timestamp()
      WHERE doc_id IN ('news:SBH-A','news:SBH-C')`,[JSON.stringify(vector)]);
    await db.query('SELECT pg_sleep(0.02)');
    const merged=await graphDocs(db,target([]),now(),vector);
    assert.equal(merged[0].source,'news:SBH-A');
    assert.deepEqual(ids(merged),['news:SBH-A','news:SBH-B','news:SBH-C']);
    assert.deepEqual(ids(await graphDocs(db,target([]),oldCutoff,vector)),['news:SBH-A','news:SBH-B']);
  }
  await db.query(`INSERT INTO research(id,market,title,summary,as_of,model_allowed,source_url)
    VALUES ('SBH-A2','WORLD','NVDA 정정','반도체 정정',now(),true,'https://example.org/a')`);
  await syncEditions(db);
  await db.query('SELECT pg_sleep(0.02)');
  assert.deepEqual(ids(await graphDocs(db,exact(),now())),['news:SBH-A2','news:SBH-B']);
  assert.deepEqual(ids(await graphDocs(db,exact(),oldCutoff)),['news:SBH-A','news:SBH-B']);
  await db.query("UPDATE research SET model_allowed=false WHERE id='SBH-A'");
  assert.deepEqual(ids(await graphDocs(db,exact(),now())),['news:SBH-B']);
  assert.deepEqual(ids(await graphDocs(db,target([]),oldCutoff)),['news:SBH-B']);
  await db.query("UPDATE instruments SET name='new issuer' WHERE symbol='NVDA'");
  await syncFixture(1);
  await db.query('SELECT pg_sleep(0.02)');
  assert.deepEqual(ids(await graphDocs(db,exact(),now())),[]);
  assert.deepEqual(ids(await graphDocs(db,exact(),oldCutoff)),['news:SBH-B']);
}));
