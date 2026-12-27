import {skip,inDatabase} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sendIntent,tradeSession,type ExecutionGateway} from '../src/execution.ts';
import {readChecks} from '../src/ontology-checks.ts';

test('early hold, owner submission, unknown quantity and transmission use separate observations',{skip},()=>inDatabase(async db=>{
  const day='2026-12-03',at='2026-12-03T01:00:00Z',clock=()=>new Date(at);
  await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,origin)
    VALUES('auto','KR','005930','테스트','KOSPI',$1,'buy',3,70000,'test','strategy'),
          ('manual','KR','005930','테스트','KOSPI',$1,'buy',3,70000,'test','owner_chat')`,[day]);
  const intent={id:'manual',market:'KR',symbol:'005930',exchange:'KOSPI',tradingDate:day,side:'buy',quantity:3,price:70000} as const;
  let posts=0;
  const gw={buyableQuantity:async()=>4,quote:async()=>({market:'KR',symbol:'005930',price:70000,currency:'KRW',
    kind:'snapshot',receivedAt:at,sourceTime:null}),order:async()=>{posts++;throw Error('omitted') }} as unknown as ExecutionGateway;
  await tradeSession(gw,'paper','KR',day,clock);
  assert.equal((await readChecks(db,'auto',new Date()))[0].status,'paused');
  assert.equal(await sendIntent({...gw,buyableQuantity:async()=>null},'paper',intent,clock),'power');
  assert.equal(await sendIntent({...gw,buyableQuantity:async()=>0},'paper',intent,clock),'power');
  assert.equal(await sendIntent(gw,'paper',intent,clock),'uncertain');
  const history=await readChecks(db,'manual',new Date());
  assert.deepEqual(history.map(h=>[h.sent,h.available]),[[null,4],[false,0],[false,null]]);
  assert.equal(history[0].quote?.price,70000);
  assert.equal((await readChecks(db,'manual',new Date(0))).length,0);
  assert.equal(JSON.stringify(history).includes('omitted'),false);
  await db.query('DROP TABLE ontology_checks');
  assert.equal(await sendIntent(gw,'paper',intent,clock),'blocked');
  assert.equal(posts,1);
}));
