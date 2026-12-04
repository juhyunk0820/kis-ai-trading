import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const {groupView}=runInNewContext(readFileSync(new URL("../../web/allocation.js",import.meta.url),"utf8")+"\nassetDisplay;",{Intl});
test("compact allocation preserves the full denominator when it groups the sixth stock and beyond",()=>{
  const total=48;
  const items=[1,2,3,4,5,6,7].map(i=>({id:"s"+i,kind:"stock",label:"종목 "+i,quantity:2*i,symbol:"SYM"+i,
    market:"US",amount:i,weightPct:100*i/total}));
  items.push({id:"cash",kind:"cash",label:"예수금",amount:20,weightPct:100*20/total});
  const group={items,total,currency:"USD"};
  const summary=groupView(group,true);
  assert.equal(summary.rows.map(r=>r.id).join(","),"cash,s7,s6,s5,s4,s3,remainder");
  assert.equal(summary.rows.at(-1).amount,3);
  assert.equal(summary.rows.reduce((n,r)=>n+r.amount,0),total);
  assert.equal(summary.cashWeight,"41.7%");
  assert.ok(summary.rows[1].detail.includes("14주") && summary.rows[1].value==="$7.00");
  assert.equal((summary.svg.match(/<path /g)||[]).length,7);
  const full=groupView(group,false);
  assert.equal(full.rows.length,8);
  assert.ok(!full.rows.some(r=>r.id==="remainder"));
});
test("one known asset and unknown cash do not yield a full-circle stock allocation",()=>{
  const g={total:null,currency:"KRW",items:[
    {id:"cash",label:"원화 예수금",kind:"cash",amount:null,weightPct:null},
    {id:"kr",kind:"stock",label:"삼성전자",symbol:"005930",market:"KR",quantity:3,amount:270000,weightPct:null},
  ]};
  const incomplete=groupView(g,true);
  assert.equal(incomplete.svg,null);assert.equal(incomplete.rows[1].weight,"—");assert.match(incomplete.rows[1].detail,/3주/);
  g.total=270000;g.items[0].amount=0;g.items[0].weightPct=0;g.items[1].weightPct=100;
  const complete=groupView(g,true);
  assert.ok(complete.svg.includes("<circle "));assert.equal(complete.cashWeight,"0%");
  assert.equal(groupView({...g,total:0,items:[]}).status,"평가 자산 없음");
});

test("Windows fills the full donut surface before drawing its sectors",()=>{
  const group={currency:"KRW",total:100,items:[
    {id:"cash",kind:"cash",label:"원화 예수금",amount:94,weightPct:94},
    {id:"stock",kind:"stock",label:"보유 종목",amount:6,weightPct:6},
  ]};
  const native=groupView(group,false,"#172638");
  assert.match(native.svg,/<rect width="128" height="128" fill="#172638"\/><g fill="none"/);
  assert.equal(native.cashWeight,"94%");
  assert.doesNotMatch(groupView(group).svg,/<rect /);
});
