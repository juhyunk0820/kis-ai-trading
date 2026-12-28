import test from 'node:test';
import assert from 'node:assert/strict';
import {deskRows,checkItems,orderBalance} from '../web/desk-model.js';

const day = '2026-12-28', market = 'US', prefix = 'decision:plan-US-'+day+':';
const stock = {market,tradingDate:day,symbol:'NVDA',name:'엔비디아',side:'buy',quantity:3,price:140,
  origin:'strategy',source:'preopen',orderClass:'autonomous'};
const c = {...stock,id:'c1',reason:'장전 판단'};
const o = {...stock,id:'o1',candidateId:c.id,status:'partial',receipt:true,filled:1,
  createdAt:'2026-12-29T01:11:00+09:00',updatedAt:'2026-12-29T01:12:00+09:00'};
const d = {ref:prefix+'S1',kind:'buy',symbol:'NVDA',side:'buy',candidateId:c.id,proposed:5,allowed:3,blocked:'reduced'};
const session = {market,day,phase:'정규장'};

test('미국 거래일로 연결하고 같은 종목의 다른 지시·규칙 주문에 장전 원본을 섞지 않는다',()=>{
  const orders = [o,{...o,id:'ax',candidateId:'c2',origin:'owner_chat',source:null},
    {...o,id:'rule',candidateId:'c3',source:'adopted'},{...o,id:'directed',candidateId:'c4',orderClass:'directed'},
    {...o,id:'other-day',tradingDate:'2026-12-29'},{...o,id:'other-market',market:'KR'}];
  const rows = deskRows({orders,candidates:[c]},market,day,[d]);
  assert.deepEqual(rows.map(r=>r.origin),['장전 AI','AX 지시','규칙 전략','오너 승인']);
  assert.deepEqual(rows.map(r=>r.decisionRef),[d.ref,undefined,undefined,undefined]);
  assert.equal(new Set(rows.map(r=>r.key)).size,4);
  const a = rows[0];
  assert.deepEqual([a.orderId,a.candidateId,a.proposed,a.allowed,a.quantity,a.filled,a.receipt,a.status,a.updatedAt],
    [o.id,c.id,5,3,3,1,true,'부분 체결',o.updatedAt]);
  assert.equal(rows[1].allowed,null);
  assert.equal(rows[1].proposed,null);
});

test('원본·후보·주문이 상충하거나 회차가 다르면 분리한다',()=>{
  for (const patch of [{side:'sell'},{quantity:2},{price:90},{symbol:'AMD'},{source:'adopted'},{candidateId:null}]) {
    const rows = deskRows({orders:[{...o,...patch}],candidates:[c]},market,day,[d]);
    assert.equal(rows.length,2);
    assert.equal(rows[0].decisionRef,undefined);
    assert.equal(rows[1].orderId,undefined);
    assert.equal(rows[1].decisionRef,d.ref);
  }
  const [row] = deskRows({orders:[o]},market,day,[{...d,ref:'decision:plan-KR-'+day+':S1'}]);
  assert.equal(row.decisionRef,undefined);
  assert.equal(deskRows({orders:[{...o,tradingDate:undefined}]},market,day).length,0);
  assert.equal(deskRows({},market,day).length,0);
});

test('시장 보류·명시적 보류·미선정·검사 차단은 접수나 0주 체결이 아니다',()=>{
  const rows = deskRows({},market,day,[
    {ref:prefix+'market-sell',kind:'market_hold',symbol:null,side:'sell'},
    {ref:prefix+'S2',kind:'hold',symbol:'AMD'},{ref:prefix+'S3',kind:'unselected',symbol:'TSLA'},
    {...d,candidateId:null,allowed:0,blocked:'budget'}
  ]);
  assert.deepEqual(rows.map(r=>r.status),['시장 보류','종목 보류','미선정','검사 차단']);
  assert.equal(rows[0].symbol,'');
  assert.equal(rows[3].allowed,0);
  assert.ok(rows.every(r=>r.filled===null && r.receipt===null && r.quantity===null));
});

test('점검 결과도 후보 ID·종목·방향·거래일이 같을 때만 연결한다',()=>{
  const check = {symbol:c.symbol,side:c.side,status:'risk',detail:'위험 공시'};
  const row = (patch:object,at=day)=>deskRows({candidates:[c],
    state:[{key:'preflight-US',value:{day:at,items:{c1:{...check,...patch}}}}]},market,day)[0];
  assert.equal(row({}).reason,'위험 공시');
  assert.equal(row({symbol:'AMD'}).reason,c.reason);
  assert.equal(row({},'2026-12-27').reason,c.reason);
  assert.equal(deskRows({candidates:[{...c,proposal:{status:'pending',reason:'위임 한도'}}]},market,day)[0].status,'승인 대기');
});

test('주문 레코드, 접수, 부분 체결·잔량 취소, 미확인 상태를 구분한다',()=>{
  const row = (status:string,receipt:boolean,filled:number)=>deskRows({orders:[{...o,status,receipt,filled}]},market,day)[0];
  assert.equal(row('open',true,0).filled,0);
  assert.equal(row('cancelled',true,1).status,'잔량 취소');
  assert.equal(row('filled',true,3).status,'체결 완료');
  assert.equal(row('not_sent',false,0).status,'미전송');
  assert.equal(row('rejected',false,0).status,'주문 거절');
  for (const item of [row('filled',false,3),row('filled',true,1),row('partial',true,0),row('open',true,1),
    row('unknown',true,1),row('uncertain',false,0),row('sending',false,0),row('partial',true,6)]) {
    assert.equal(item.filled,null);
    assert.notEqual(item.tone,'mint');
  }
});

test('마감 후 미해결 주문·자료 누락·보고서 지연을 라우팅하고 정상 접수와 보류는 경고하지 않는다',()=>{
  assert.deepEqual(checkItems({orders:[o],automation:{markets:[session]}}),[]);
  const items = checkItems({orders:[o,{...o,id:'past',status:'unknown',tradingDate:'2026-12-04'}],
    automation:{markets:[{...session,phase:'장 마감',progress:{steps:[
      {key:'model',tone:'held'},{key:'power',label:'구매력',tone:'attention',status:'수량 미확인'}
    ]}}]},assetAllocation:{scope:'byCurrency'},reportDelays:[{day,message:'분석 지연'}]});
  assert.deepEqual(items.map(x=>x.action),['order','order','account','account','aiops']);
  assert.equal(items[1].orderId,'past');
  assert.equal(items[3].market,market);
});

const order = {...o,exchange:'NASD'};
const position = {market,symbol:o.symbol,exchange:'NASD',quantity:1,valueKrw:200000};
const balance = {mode:'paper',holdings:[position],asOf:'2026-12-28T16:20:00Z',
  accountDetails:{mode:'paper',balanceStartedAt:'2026-12-28T16:18:00Z'}};

test('체결 관측과 잔고 조회 구간을 비교하되 같은 수량도 개별 주문의 반영으로 확정하지 않는다',()=>{
  const [row]=deskRows({...balance,orders:[order]},market,day);
  const b=orderBalance(balance,order);
  assert.deepEqual(row.balance,b);
  assert.deepEqual([b.asOf,b.startedAt,b.quantity,b.valueKrw,b.observedAt,b.observedFilled],
    [balance.asOf,balance.accountDetails.balanceStartedAt,1,200000,order.updatedAt,1]);
  assert.equal(b.status,'대조 필요');
  assert.match(b.detail,/총 보유량/);
  assert.equal(orderBalance({...balance,asOf:o.createdAt,accountDetails:{}},order).status,'새 잔고 대기');
  assert.match(orderBalance({...balance,accountDetails:{balanceStartedAt:o.updatedAt}},order).detail,/조회 중/);
  assert.match(orderBalance({...balance,accountDetails:{}},order).detail,/불명확/);
  assert.match(orderBalance(balance,{...order,updatedAt:null}).detail,/관측 시각/);
  assert.equal(deskRows({...balance,candidates:[c]},market,day)[0].balance,null);
});

test('국내 KIS 잔고의 KRX는 주문의 KOSPI·KOSDAQ과 대조하되 서로 다른 상장 시장과 중복 잔고를 합치지 않는다',()=>{
  const kr = {...position,market:'KR',symbol:'005930',exchange:'KRX'};
  const snapshot = {...balance,holdings:[kr]};
  const buy = {...order,market:kr.market,symbol:kr.symbol,exchange:'KOSPI'};
  for (const exchange of ['KOSPI','KOSDAQ','KRX']) {
    const [row] = deskRows({...snapshot,orders:[{...buy,exchange}]},'KR',day);
    assert.deepEqual([row.balance?.quantity,row.balance?.valueKrw,row.balance?.status],[1,200000,'대조 필요']);
  }
  assert.equal(orderBalance({...snapshot,holdings:[{...kr,exchange:'KOSDAQ'}]},buy).quantity,null);
  assert.equal(orderBalance({...snapshot,holdings:[kr,{...kr,exchange:'KOSPI'}]},buy).quantity,null);
  assert.equal(orderBalance(snapshot,{...buy,exchange:'NXT'}).quantity,null);
  assert.equal(orderBalance({...balance,holdings:[{...position,exchange:'KRX'}]},{...order,exchange:'KOSPI'}).quantity,null);
});

test('잔고 누락·중복·거래소 변경·다른 운용 환경은 수량 미확인으로 둔다',()=>{
  for(const holdings of [[],[position,position],[{...position,exchange:'NYSE'}],[{...position,market:'KR'}],
    [{...position,symbol:'AMD'}],[{...position,quantity:null}],[{...position,quantity:-1}]]){
    const b=orderBalance({...balance,holdings},{...order,side:'sell',status:'filled',filled:order.quantity});
    assert.deepEqual([b.status,b.quantity,b.valueKrw],['대조 필요',null,null]);
  }
  const other=orderBalance({...balance,mode:'live'},order);
  assert.deepEqual([other.quantity,other.asOf],[null,null]);
  assert.equal(orderBalance({...balance,holdings:[{...position,exchange:undefined}]},o).quantity,null);
});

test('주문별 대조는 미접수·미확인·부분 체결 후 취소를 각각 다르게 표시한다',()=>{
  const b=(status:string,filled:number,receipt=true)=>orderBalance(balance,{...order,status,filled,receipt});
  assert.equal(b('open',0).status,'체결 대기');
  assert.equal(b('unknown',1).status,'체결 대사 필요');
  assert.equal(b('filled',3,false).observedFilled,null);
  assert.equal(b('rejected',0,false).status,'반영 대상 없음');
  assert.equal(b('cancelled',0).status,'반영 대상 없음');
  assert.equal(b('cancelled',1).status,'대조 필요');
  assert.equal(b('cancelled',1).observedFilled,1);
});

test('장전 후보가 매수 정지된 경우 제안 수량을 허용 수량으로 복사하지 않는다',()=>{
  const [row]=deskRows({candidates:[{...c,aiGate:'stopped'}]},market,day);
  assert.equal(row.allowed,0);
  assert.equal(row.proposed,null);
  assert.equal(row.status,'검사 차단');
});
