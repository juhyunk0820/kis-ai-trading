import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncIdentities,lookupListing,matchListings} from '../src/ontology-identity.ts';

test('issuer, sector and code histories are not backdated or joined by name',{skip},()=>inDatabase(async db=>{
  await db.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES
    ('KR','001001','가상보통주','KOSPI'),('KR','001002','가상우선주','KOSPI'),
    ('US','DOW','ACME','NYSE'),('US','BBB','ACME','NYSE');
    INSERT INTO dart_corps(stock_code,corp_code,name) VALUES
    ('001001','00000001','가상기업'),('001002','00000001','가상기업');
    INSERT INTO instrument_meta(market,symbol,sector_large) VALUES('KR','001001','10');
    INSERT INTO sector_codes(division,code,name) VALUES ('0','10','금융');
    INSERT INTO financial_snapshots(market,symbol,data,fetched_at) VALUES('US','DOW','{"cik":"0000000123"}',now());`);
  assert.equal(await syncIdentities(db),4);
  assert.equal(await syncIdentities(db),0);
  const time=async()=> (await db.query('SELECT clock_timestamp()::text t')).rows[0].t;
  const first=await time();
  assert.equal(await lookupListing(db,'KR','001001',new Date(0)),null);
  const a=await lookupListing(db,'KR','001001',first);
  const b=await lookupListing(db,'KR','001002',first);
  assert.ok(a?.issuer&&b?.issuer);
  assert.notEqual(a.id,b.id);
  assert.equal(a.issuer.id,b.issuer.id);
  assert.equal(a.sector?.name,'금융');
  assert.equal((await lookupListing(db,'US','DOW',first))?.issuer?.externalId,'0000000123');
  assert.equal((await matchListings(db,'US','acme',first)).length,2);
  assert.equal(await lookupListing(db,'KR','DOW',first),null);
  await db.query("UPDATE instrument_meta SET sector_large='11'");
  assert.equal(await syncIdentities(db),1);
  const changed=await lookupListing(db,'KR','001001',await time());
  assert.ok(changed);
  assert.equal(changed.id,a.id);
  assert.equal(changed.sector?.code,'11');
  assert.equal((await lookupListing(db,'KR','001001',first))?.sector?.code,'10');
  await db.query("UPDATE dart_corps SET corp_code='00000002' WHERE stock_code='001001'");
  assert.equal(await syncIdentities(db),1);
  assert.notEqual((await lookupListing(db,'KR','001001',await time()))?.id,a.id);
  await db.query("UPDATE instruments SET active=false WHERE symbol='001002'");
  await syncIdentities(db);
  assert.equal(await lookupListing(db,'KR','001002',await time()),null);
  assert.equal((await lookupListing(db,'KR','001002',first))?.id,b.id);
}));
