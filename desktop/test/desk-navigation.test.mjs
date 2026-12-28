import assert from "node:assert/strict";
import test from "node:test";
import {controlReplies, groupOfPage, holdingFocus, listForDay, matchesReview, menuGroups, orderFocus, ownerPages, pageKey, remember, selectedLedger, visibleCount} from "../src/desk-navigation.ts";
import {selectedRow} from "../src/desk-state.ts";
import {deskRows} from "../../web/desk-model.js";
import {readFileSync} from "node:fs";
import {groups, ownerIds} from "../../web/desk-core.js";

test("Windows destinations use the same desk groups as the web and have one route each", () => {
  assert.equal(menuGroups.length, 8);
  assert.deepEqual(menuGroups.map(([title, labels]) => [title, labels.map(label => pageKey[label])]),
    groups);
  assert.equal(groupOfPage("운영 점검"), "운영 관리");
  assert.deepEqual(menuGroups.flatMap(([, labels]) => labels).sort(), Object.keys(pageKey).sort());
  assert.equal(groupOfPage("AI 판단 평가"), "AI 판단");
  assert.equal(groupOfPage("공지사항"), "운영 관리");
  assert.equal(groupOfPage("거래 일지"), "주문·체결");
});

test("owner screens keep the prior Windows privilege boundary", () => {
  assert.deepEqual([...ownerPages].map(label => pageKey[label]).sort(),
    [...ownerIds].sort());
  for (const label of ["시그널","추천 전략","전략 만들기","전략 보관함","전략 설정","관심종목","AI 운영","AI 판단 평가","운영 점검"])
    assert.ok(ownerPages.has(label));
  for (const label of ["운용 데스크","시장·후보","거래 일지","AX·보고서","공지사항"])
    assert.equal(ownerPages.has(label), false);
});

const makeSnapshot = () => {
  const market = "US", symbol = "TEST", exchange = "NAS", tradingDate = "2026-12-28";
  const orders = ["first","second"].map((id,i) => ({id, market,symbol,exchange,tradingDate, side:"buy",
    quantity:5,filled:i?2:5,receipt:true,status:i?"partial":"filled",origin:"owner_chat",updatedAt:"2026-12-28T16:00:00Z"}));
  return {mode:"fixture", orders, candidates:[], automation:{markets:[{market,day:tradingDate}]},
    holdings:[{market:"KR",symbol,exchange:"KRX",quantity:20},{market,symbol,exchange,quantity:7}],
    asOf:"2026-12-28T16:01:00Z",accountDetails:{balanceStartedAt:"2026-12-28T16:00:50Z"}};
};

test("ledger selection follows a single order and market, with no inference from current totals", () => {
  const d = makeSnapshot(), f = orderFocus(d, d.orders[1]);
  assert.deepEqual(holdingFocus(d,d.holdings[1]).day,f.day);
  assert.equal(holdingFocus(d,d.holdings[0]),null);
  const match = selectedLedger(d, f);
  assert.equal(match.order.id,"second");
  assert.equal(match.row.status,"부분 체결");
  assert.equal(match.row.balance.observedFilled,2);
  assert.equal(match.holding.quantity,7);
  assert.equal(match.row.balance.status,"대조 필요");
  for(const changed of [{market:"KR"},{symbol:"DIFFERENT"},{day:"2026-12-27"},{orderId:"missing"}]) {
    assert.equal(selectedLedger(d,{...f,...changed}).order,undefined);
  }
  d.orders[1].receipt = false;
  assert.equal(selectedLedger(d,f).row.balance.observedFilled,null);
  d.holdings.push(d.holdings[1]);
  assert.equal(selectedLedger(d,f).holding,undefined);
  d.orders.pop();
  assert.equal(selectedLedger(d,f).order,undefined);
});

test("older records with missing trading dates support explicit ID only", () => {
  const d=makeSnapshot();
  const old=d.orders[0];delete old.tradingDate;
  assert.equal(orderFocus(d,old),null);
  assert.equal(selectedLedger(d,null,old.id).order,old);
  d.orders.push({...old});
  assert.equal(selectedLedger(d,null,old.id).order,undefined);
});

test("a pending approval cannot follow the user to a different stock, day or candidate", () => {
  const candidate = makeSnapshot().orders[0];
  const focus={market:candidate.market,day:candidate.tradingDate,symbol:candidate.symbol,candidateId:candidate.id};
  assert.equal(matchesReview(focus,candidate),true);
  assert.equal(matchesReview(null,candidate),false);
  for (const changed of [{market:"KR"},{day:"2026-12-29"},{symbol:"TEST2"},{candidateId:"another"},{candidateId:undefined}])
    assert.equal(matchesReview({...focus,...changed},candidate),false);
  const app = readFileSync(new URL("../src/App.tsx",import.meta.url),"utf8");
  for (const name of ["choose","clearSelection"]) {
    const block=app.slice(app.indexOf("function "+name+"(")).split("\n  }")[0];
    assert.match(block,/setOwnerAction\(null\)/);
    assert.match(block,/setVerification\(""\)/);
  }
  assert.match(app,/!matchesReview\(focus, candidate\)/);
});

test("returning to a narrow desk restores the source filter, step and rows beyond the initial twelve", () => {
  const focus={market:"US",day:"2026-12-28",orderId:"13"};
  const list={...listForDay(focus),filter:"AX 지시",limit:24,step:"order"};
  const history=remember([],{page:"운용 데스크",focus,list,y:1130},"시장·후보");
  const restored=listForDay(focus,history[0].list);
  assert.deepEqual(restored,list);
  for (const changed of [{market:"KR"},{day:"2026-12-29"}]) {
    const next=listForDay({...focus,...changed},restored);
    assert.equal(next.filter,"");assert.equal(next.limit,12);assert.equal(next.step,"");
  }
  const rows=Array.from({length:40},(_,i)=>({orderId:String(i+1)})), selected=rows[12];
  assert.ok(rows.slice(0,visibleCount(rows,selected,restored.limit)).includes(selected));
  const newer=[...rows.slice(-20),...rows];
  assert.equal(visibleCount(newer,selected,restored.limit),33);
  assert.equal(visibleCount(newer,undefined,restored.limit),24);
});

test("back navigation caps retained pages and strips approval data from a selection", () => {
  const visit={page:"운용 데스크",y:235,focus:{market:"US",day:"2026-12-28",orderId:"first",password:"never",secret:"never"}};
  let history=[];
  for(let i=0;i<15;i++)history=remember(history,{...visit,y:i},"거래 일지");
  assert.equal(history.length,12);
  assert.equal(history[0].y,3);
  assert.equal(remember(history,visit,"운용 데스크"),history);
  assert.deepEqual(history.at(-1).focus,{market:"US",day:"2026-12-28",orderId:"first"});
});

test("the Windows desk keeps explicit confirmation available for stops during interrupted approval flow", () => {
  const app = readFileSync(new URL("../src/App.tsx",import.meta.url),"utf8");
  assert.match(app,/approvalReady = connected && data != null && data\.automation\?\.workerDelayed !== true/);
  assert.match(app,/<ApprovalGate ready=\{approvalReady\}>/);
  assert.match(app,/disabled=\{!data.settingsVersion\} onPress=\{\(\) => review\("halt"\)\}/);
  assert.match(app,/initial=\{control\}/);
  assert.match(app,/controlReplies\(nextControl, ticket,/);
  assert.doesNotMatch(app,/["']\/api\/control["']/);
  assert.match(app,/draft=\{focus \? inquiry\(focus\) : undefined\}/);
  assert.match(app,/scope\.current !== next[\s\S]*setFocus\(null\); setHistory\(\[\]\)/);
});

test("a late pause response cannot dismiss a newer halt ticket or overwrite its feedback", async () => {
  for (const success of [true,false]) {
    const current={current:1};
    let review="pause", notice="", failure="";
    const replies=()=>controlReplies(current,current.current,
      message=>{review="";notice=message;}, error=>{failure=error;});
    const pause=replies();
    const pending=Promise.resolve().then(()=>success ? pause.onDone("일시 정지") : pause.onFailure("이전 요청 실패"));
    current.current++;
    review="halt";
    const halt=replies();
    halt.onFailure("비상 정지 확인 필요");
    await pending;
    assert.equal(review,"halt");
    assert.equal(notice,"");
    assert.equal(failure,"비상 정지 확인 필요");
    halt.onDone("비상 정지");
    assert.equal(review,"");
    assert.equal(notice,"비상 정지");
    current.current++;
    halt.onFailure("stale");
    assert.equal(failure,"비상 정지 확인 필요");
  }
});

test("an implicit first row is anchored when opening detail, even if new orders reorder the desk before return", () => {
  const session={market:"US",day:"2026-12-28"};
  for (const focus of [null,session]) for(const target of ["시장·후보","거래 일지","보유 자산","AX·보고서"]) {
    const data=makeSnapshot();
    const rows=()=>deskRows(data,session.market,session.day);
    const displayed=rows()[0];
    const visit={page:"운용 데스크",focus,y:123};
    const [saved]=remember([],visit,target,displayed);
    data.orders.unshift({...data.orders[0],id:"newer"});
    assert.equal(rows()[0].orderId,"newer");
    assert.equal(selectedRow(rows(),saved.focus)?.orderId,"first");
    assert.equal(saved.y,123);
    assert.equal("balance" in saved.focus,false);
    assert.deepEqual(remember([],visit,"전략 설정")[0].focus,focus);
  }
  const desk=readFileSync(new URL("../src/UnifiedDesk.tsx",import.meta.url),"utf8");
  assert.match(desk,/onOpen:ctx\.onRowOpen/);
  const app=readFileSync(new URL("../src/App.tsx",import.meta.url),"utf8");
  assert.match(app,/onRowOpen=\{\(to,row,report\) => open\(to,row,report,row\)\}/);
  assert.match(app,/remember\(items, visit, to, displayedRow\)/);
});
