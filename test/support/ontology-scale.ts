// Opt-in sizing check. Run only on an isolated TEST_EXTERNAL_DATABASE_URL.
import {inDatabase,skip} from './ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {refreshOntology} from '../../src/ontology-worker.ts';
import {ontologyApi} from '../../src/ontology-api.ts';

test('synthetic master and document backlog on a separate schema',{skip},t=>inDatabase(async db=>{
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name)
    SELECT 'KR',lpad(n::text,6,'0'),'KOSPI','연습'||n FROM generate_series(1,9000) n;
    INSERT INTO disclosures(receipt_no,symbol,corp_name,report_name,filer,received_date,fetched_at)
    SELECT n::text,lpad((1+n%9000)::text,6,'0'),'회사','공시','회사',CURRENT_DATE-2,now()-interval '1 day'
    FROM generate_series(1,36000) n;
    INSERT INTO financial_snapshots(market,symbol,data,fetched_at)
    SELECT market,symbol,jsonb_build_object('value',repeat('a',1000)),now()-interval '1 day' FROM instruments;
    INSERT INTO research(id,market,title,summary,as_of,model_allowed)
    SELECT 'SBH-'||n,'WORLD','연습310 공장','연습310 최근 발표',now(),true FROM generate_series(1,2000) n;
    ANALYZE instruments; ANALYZE research; ANALYZE disclosures; ANALYZE financial_snapshots`);
  for (const run of ['initial','next']){
    const start=performance.now();
    assert.equal(await refreshOntology(),100);
    t.diagnostic(run+' ms '+Math.round(performance.now()-start));
  }
  const times:number[]=[];
  for(let i=0;i<10;i++){
    const start=performance.now();
    const r=await ontologyApi('listing',new URLSearchParams({market:'KR',symbol:'000310'}),true,'GET');
    assert.equal(r.status,200);
    assert.ok('editions' in r.body&&r.body.editions.length===8);
    times.push(Math.round(performance.now()-start));
  }
  t.diagnostic('listing ms '+times.join(' '));
  t.diagnostic(JSON.stringify((await db.query(`SELECT sum(pg_total_relation_size(c.oid)) AS bytes
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relkind='r' AND c.relname LIKE 'ontology_%'`)).rows[0]));
}));
