import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectClaims} from '../src/quality-claims.ts';

const order={symbol:'AAPL',market:'US',quantity:5,filled:2,price:123.4,status:'partial',side:'buy'};
const sources=[
  {id:'T-1',label:'주문',data:order},
  {id:'T-2',label:'조회 오류',data:{error:'조회 실패',...order}},
  {id:'T-3',label:'잘림',data:{truncated:true,...order}},
  {id:'T-4',label:'미전달'},
  {id:'portfolio',label:'포트폴리오',data:{cashKrw:250000,navKrw:500000}},
];
test('미전달·오류·날조 인용은 제외하고 나머지 해설은 보존한다',()=>{
  const result=inspectClaims('주문 내역입니다. 전량 체결입니다 [T-2]. 참고해 주세요.',['T-1','T-2','T-3','T-4','T-99','T-1'],sources);
  assert.deepEqual(result.ids,['T-1']);
  assert.match(result.answer,/주문 내역입니다\. 확인 불가.* 참고해 주세요\./);
  assert.ok(result.issues.includes('invalid_citation'));
  assert.ok(result.issues.includes('invalid_source'));
  assert.match(inspectClaims('5주 체결 [T-99]',['T-1'],sources).answer,/확인 불가/);
});
test('체결 수량은 한 건으로 식별된 주문에서만 정정한다',()=>{
  for (const text of ['전량 체결됐습니다.','5주 중 5주 체결','미체결입니다.','잔량 4주','체결 4/5주']) {
    const response=inspectClaims(text,['T-1'],sources);
    assert.match(response.answer,/5주 중 2주 체결/);
    assert.equal(response.corrected,true);
  }
  for (const text of ['5주 중 2주 체결, 잔량 3주입니다.','체결 2/5주','체결 여부는 확인이 필요합니다.','매수 요청은 카드에서 승인하세요.']) {
    assert.equal(inspectClaims(text,['T-1'],sources).answer,text);
  }
  for (const text of ['AAPL 6주 주문','3주 취소','NVDA 2주 체결']) {
    assert.match(inspectClaims(text,['T-1'],sources).answer,/확인 불가/);
  }
});
test('금액이 같아도 다른 통화·다른 항목·다른 출처라면 근거로 쓸 수 없다',()=>{
  const ids=['T-1','portfolio'];
  for (const text of ['AAPL 지정가 123.4 USD입니다.','순자산 500,000원, 예수금 25만원입니다.']) {
    assert.equal(inspectClaims(text,ids,sources).answer,text);
  }
  for (const text of ['예수금 500,000원','순자산 600,000원','예수금 25만원 [T-1]','AAPL 지정가 123.4원','순자산 500000 USD']) {
    assert.match(inspectClaims(text,ids,sources).answer,/확인 불가/);
  }
});
test('여러 주문을 더하거나 다른 주문 수량을 근거로 옮기지 않는다',()=>{
  const wrapped=[{id:'T-5',label:'주문 조회',data:[order,{...order,symbol:'NVDA',filled:4}]}];
  const run=(s:string)=>inspectClaims(s,['T-5'],wrapped).answer;
  assert.match(run('총 6주 체결'),/확인 불가/);
  assert.match(run('NVDA 2주 체결'),/5주 중 4주 체결/);
  assert.equal(run('AAPL 2주 체결. NVDA 4주 체결.'),'AAPL 2주 체결. NVDA 4주 체결.');
  const uncertain=[{id:'T-6',label:'미확인',data:{...order,status:'uncertain',filled:0}}];
  assert.match(inspectClaims('미체결입니다.',['T-6'],uncertain).answer,/확인 불가/);
  assert.match(inspectClaims('체결 0주',[],[]).answer,/확인 불가/);
});
