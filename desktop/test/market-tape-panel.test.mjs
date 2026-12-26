import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const tape = runInNewContext(
  readFileSync(new URL("../../web/tape.js", import.meta.url), "utf8") + "\ntapeView;",
  {
    document: { addEventListener() {} }, matchMedia: () => ({ matches:true }),
    clock: t => t + " KST", fmt: String, percent: String, note: String,
    esc: text => String(text).replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
  },
);

test("시세 카드는 구독과 모의 조회를 구분하고 원본·수신 시간을 분리한다", () => {
  const item = {kind:"stock",name:"애플",symbol:"AAPL",currency:"USD",price:100,changePct:1,
    sourceDay:"2026-12-28",sourceTime:"00:03:10",receivedAt:"00:03:12",statusLabel:"장중 구독",quality:"체결 구독",live:true};
  const html = tape.section({feedStatus:"미국 · 구독 연결됨 · 최근 30초 구독 수신 1/2 · 조회 대상 1",items:[item, {...item,symbol:"MSFT",name:"<이름>",statusLabel:"모의 조회 · 지연 가능",
    live:false,sourceDay:null,sourceTime:null,quality:"모의 조회 · 지연 가능"}]});
  assert.match(html,/● 장중 구독.*체결 구독 · 2026-12-28.*원본 00:03:10 KST.*수신 00:03:12 KST/);
  assert.match(html,/&lt;이름>.*모의 조회 · 지연 가능.*기준일 미제공.*원본 시각 미제공/);
  assert.equal(html.match(/tape-live/g)?.length,1);
  assert.equal(html.match(/구독 수신 1\/2 · 조회 대상 1/g)?.length,1);
  assert.doesNotMatch(html,/실시간|<이름>/);
});

test("이전 서버와 연결해도 기준 시각을 원본이나 수신 시각으로 단정하지 않는다", () => {
  const html = tape.section({items:[{symbol:"SP500", name:"S&P 500",kind:"index",price:5000,asOf:"09:00:00"}]});
  assert.match(html,/기준 09:00:00 KST/);
  assert.doesNotMatch(html,/수신 09:00:00|원본 09:00:00|undefined|tape-feed/);
});

test("수신 상태가 변해도 열어 둔 종가 표는 유지된다", () => {
  let details = null;
  const el = {
    querySelector: () => details,
    set innerHTML(_) { details = { open:false, querySelector: () => ({}) }; },
  };
  tape.renderSection(el, {items:[]});
  assert.equal(details.open,false);
  details.open = true;
  tape.renderSection(el, {items:[],feedStatus:"구독 연결 중"});
  assert.equal(details.open,true);
  details.open = false;
  tape.renderSection(el, {items:[],feedStatus:"구독 연결됨"});
  assert.equal(details.open,false);
});
