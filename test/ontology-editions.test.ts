import {skip,inDatabase} from './support/ontology.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {syncIdentities} from '../src/ontology-identity.ts';
import {syncEditions,readEdition,ontologyMatchSql} from '../src/ontology-editions.ts';

test('bounded edition indexing, distinct stock hits, corrected source, live revocation',{skip},()=>inDatabase(async db=>{
  await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES
      ('US','AAPL','NASD','애플'),('US','NVDA','NASD','엔비디아'),('KR','000660','KOSPI','SK하이닉스');
    INSERT INTO research(id,market,title,summary,as_of,source_url,model_allowed)
      VALUES('SBH-a','WORLD','AAPL NVDA NVDA','실적',now()-interval '2 hours','https://example.org/1',true);
    INSERT INTO disclosures(receipt_no,symbol,corp_name,report_name,filer,received_date)
      VALUES('d','000660','SK하이닉스','실적','회사',current_date-1)`);
  await syncIdentities(db);
  assert.equal(await syncEditions(db),2);
  assert.equal(await syncEditions(db),0);
  const ed=async(ref:string)=>(await db.query('SELECT id FROM ontology_editions WHERE source_ref=$1 AND revoked_at IS NULL',[ref])).rows[0].id;
  const now=()=>new Date(Date.now()+10000);
  const a=await ed('news:SBH-a'),d=await ed('disclosure:d');
  assert.equal((await readEdition(db,a,now())).mentions.length,3);
  assert.equal((await readEdition(db,d,now())).mentions[0].symbol,'000660');
  assert.equal(await readEdition(db,a,new Date(0)),null);
  const hits=async (market:string)=> (await db.query(`SELECT * FROM (
    SELECT source_ref AS id,kb_hash AS hash FROM ontology_editions
  ) d WHERE ${ontologyMatchSql('d',"'NVDA'",'$1','NULL')}`,[market])).rowCount;
  assert.equal(await hits('US'),1);
  assert.equal(await hits('KR'),0);
  await db.query("UPDATE disclosures SET report_name='정정'");
  assert.equal(await readEdition(db,d,now()),null);
  assert.equal(await syncEditions(db),1);
  assert.notEqual(await ed('disclosure:d'),d);
  await db.query(`INSERT INTO research(id,market,title,summary,as_of,source_url,model_allowed)
    VALUES('SBH-b','WORLD','NVDA 정정','','2026-01-01','https://example.org/1',false)`);
  assert.equal(await readEdition(db,a,now()),null);
  assert.equal(await hits('US'),0);
}));
