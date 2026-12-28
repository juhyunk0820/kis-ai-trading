import test from 'node:test';
import assert from 'node:assert/strict';
import {inDatabase,skip} from './support/ontology.ts';
import {seedShadow} from './support/shadow-fixture.ts';
import {freezeSource} from '../src/comparison-source.ts';
import {performance} from '../src/comparison-performance.ts';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';

test('장기 가격 비교는 매도 부호를 뒤집지 않고 미선정과 명시 보류, 시장 보류를 분리한다',{skip},()=>inDatabase(async db=>{
  const {marker}=await seedShadow(db,'US','2026-11-02');
  const f=syntheticEvaluation();
  const original=await freezeSource(db,marker);
  assert(original.ok);
  for(const p of f.prices)await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,open,close,source,adjustment)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[p.market,p.kind,p.symbol,p.day,p.revision,p.sessionClose,p.observedAt,p.open,p.close,p.source,p.adjustment]);
  const kinds=['buy','sell','hold','unselected'] as const;
  const samples=kinds.map(kind=>({...original,source:{...original.source,items:[{...original.source.items[0],kind}]}}));
  const read=(at:string)=>performance(db,samples,f.calendar.US,new Date(at),'frozen');
  const result=await read(f.asOf);
  assert.equal(result.groups.length,12);
  assert.equal(result.marketHolds.length,4);
  for(const g of result.groups){
    assert.equal(g.paired,1);
    assert.equal(g.total,1);
    if(g.horizon===20){
      assert(Math.abs(g.stockPct!-12)<1e-8);
      assert(Math.abs(g.relativePct!-7)<1e-8);
    }
  }
  const early=await read('2026-11-03T03:00Z');
  assert(early.groups.filter(g=>g.horizon>1).every(g=>g.stockPct===null&&g.paired===0));
  await db.query("DELETE FROM price_revisions WHERE kind='index' AND market='US'");
  const partial=await read(f.asOf);
  assert.notEqual(partial.digest,result.digest);
  assert(partial.groups.every(g=>g.stockCount===1&&!g.paired&&g.relativePct===null));
  assert.equal((await db.query('SELECT FROM orders')).rowCount,0);
}));
