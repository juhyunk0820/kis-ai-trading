import assert from "node:assert/strict";
import test from "node:test";
import {activeMarket,canReadPlan,checkTarget,planMatches,rowFocus,selectedRow,selectedStep} from "../src/desk-state.ts";
import {checkItems,deskRows,receiptReview} from "../../web/desk-model.js";

const day="2026-12-28", market="US", symbol="NVDA";
const opening={market,day,phase:"정규장",progress:{steps:[{key:"selection",tone:"done"},{key:"order",tone:"attention"}]}};
const o={id:"o1",market,tradingDate:day,symbol,side:"buy",origin:"strategy",source:"preopen",
  quantity:4,filled:1,receipt:true,status:"partial",candidateId:"c1"};
const prior={...o,id:"o2",origin:"owner_chat",source:null,candidateId:"c2",tradingDate:"2026-12-24"};
const account={mode:"paper",canManageStrategy:true,automation:{markets:[{market:"KR",phase:"장 마감",day},opening]},
  orders:[o,prior,{...prior,id:"o3",candidateId:"c3",tradingDate:day}]};
const decision={ref:"decision:plan-US-"+day+":S1",kind:"buy",symbol,side:"buy",candidateId:"c1",proposed:5,allowed:4};

test("Windows는 접수번호 미확인과 최종 체결 미확인에 서로 다른 안내를 표시한다",()=>{
  const sending={...o,receipt:false,status:"sending",filled:0};
  assert.match(receiptReview(account,sending).hint,/응답을 먼저 기다/);
  assert.equal(receiptReview(account,{...sending,status:"uncertain"}).canLink,true);
  assert.equal(receiptReview(account,{...o,status:"unknown"}).canLink,false);
  assert.equal(receiptReview(account,{...sending,receipt:undefined}),null);
  assert.equal(receiptReview({...account,canManageStrategy:false},sending),null);
  assert.equal(receiptReview({...account,mode:"fixture"},sending),null);
  assert.equal(receiptReview(account,o),null);
});

test("Windows 운용 데스크는 선택한 시장, 점검 단계, 현재 진행을 우선순위대로 유지한다",()=>{
  assert.equal(activeMarket(account,null),opening);
  assert.equal(activeMarket(account,{market:"KR",day}).market,"KR");
  assert.equal(activeMarket({},null),undefined);
  assert.equal(selectedStep(opening,"").key,"order");
  assert.equal(selectedStep(opening,"selection").key,"selection");
  assert.equal(selectedStep({},""),undefined);
});

test("권한·시장·거래일·원본이 맞는 경우만 개별 판단을 수용한다",()=>{
  const plan={market,day,mode:"paper",capture:"present",entries:[decision]};
  assert.equal(planMatches(account,market,day,plan),true);
  for(const p of [{market:"KR"},{day:"2026-12-29"},{mode:"fixture"},{entries:[null]},{capture:"missing"}])
    assert.equal(planMatches(account,market,day,{...plan,...p}),false);
  assert.equal(planMatches(account,market,day,{...plan,entries:[],capture:"missing"}),true);
  assert.equal(canReadPlan({...account,canManageStrategy:false}),false);
  assert.equal(canReadPlan({...account,mode:"live"}),false);
});

test("같은 종목의 AI 판단과 AX 지시를 구분하며 여러 주문에 걸친 후보를 임의로 선택하지 않는다",()=>{
  const rows=deskRows(account,market,day,[decision]),f={market,day,symbol};
  assert.equal(selectedRow(rows,f),undefined);
  const ai=selectedRow(rows,{...f,candidateId:"c1"});
  assert.deepEqual([ai.orderId,ai.origin,ai.proposed,ai.allowed,ai.filled],["o1","장전 AI",5,4,1]);
  const then={...rowFocus(ai),asOf:"2026-12-29T01:00:00Z"};
  assert.deepEqual(rowFocus(ai,then),then);
  const owner=selectedRow(rows,{...f,orderId:"o3"});
  assert.equal(owner.origin,"AX 지시");
  const next=rowFocus(owner,then);
  assert.equal(next.asOf,undefined);
  assert.equal(next.decisionRef,undefined);
  assert.equal(selectedRow([owner],then),undefined);
  assert.equal(selectedRow([ai,{...ai,orderId:"o4"}],{...f,candidateId:"c1"}),undefined);
});

test("이전 미국 거래일의 미해결 주문은 오늘 주문이 아닌 해당 주문의 일지로 이동한다",()=>{
  const item=checkItems(account).find(c=>c.orderId);
  const target=checkTarget(account,item);
  assert.equal(target.page,"거래 일지");
  assert.deepEqual([target.focus.market,target.focus.day,target.focus.orderId,target.focus.symbol],[market,prior.tradingDate,"o2",symbol]);
  assert.equal(checkTarget({...account,orders:[o]},item).focus,undefined);
  assert.equal(checkTarget(account,{...item,market:"KR"}).focus,undefined);
  assert.deepEqual(checkTarget(account,{action:"evaluation",market}),{page:"AI 판단 평가",focus:{market,day}});
  assert.deepEqual(checkTarget(account,{action:"aiops"}),{page:"AI 운영"});
});
