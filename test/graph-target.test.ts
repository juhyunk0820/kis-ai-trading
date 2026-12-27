import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {graphTarget,eligibleAt,marketDate,checkClock} from '../src/graph-target.ts';
import {syncIdentities} from '../src/ontology-identity.ts';
test('G04,09,10 · 관측과 현지 거래일, 늦은 수신과 뒤늦은 종목 연결',()=>{
 const at=new Date('2026-12-29T00:05:00+09:00');
 assert.equal(marketDate('US',at),'2026-12-28');
 assert.equal(marketDate('KR',at),'2026-12-29');
 for(const t of ['2026-02-30T10:00:00Z','2026-12-29T01:00:00Z','2026-12-01'])assert.equal(checkClock(t,at),null);
 assert.equal(eligibleAt(at.toISOString(),[at,new Date(+at+1)]),false);
 assert.equal(eligibleAt(at.toISOString(),[at,null]),false);
});
test('G01-03 · 대상과 이름의 충돌, 코드 재사용, 오너 명령 차단',{skip},()=>inDatabase(async c=>{
 await c.query("INSERT INTO instruments(market,symbol,name,exchange) VALUES('US','NVDA','엔비디아','NAS'),('US','DOW','동명','NYS'),('US','AMD','동명','NAS')");
 await syncIdentities(c);
 const ask=(question:string,symbol?:string)=>graphTarget(c,{market:'US',symbol,question},false,new Date());
 const a=await ask('엔비디아와 NVDA를 각각 보여줘.');
 assert('symbols' in a);assert.deepEqual(a.symbols,['NVDA']);
 for(const q of ['DOW가 어떻게 됐어?','동명 조회','어제 판단은?'])assert.equal((await ask(q) as any).status,'clarify');
 assert.equal((await ask('AMD 매수 판단','NVDA') as any).status,'clarify');
 assert.equal((await ask('NVDA 5주 매수해봐') as any).status,'denied');
}));
