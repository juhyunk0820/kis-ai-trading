import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const panel = runInNewContext(
  readFileSync(new URL("../../web/automation.js", import.meta.url), "utf8") + "\nautomationPanel;",
  {
    panel: (title, body) => title + body, go: () => "", fmt: String, epoch: 1,
    marketName: m => m === "KR" ? "국내" : "미국",
    esc: text => String(text).replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
  },
);
const base = {
  day:"2026-12-28", phase:"정규장", schedule:"다음 장전 판단", decision:"이전 판단",
  candidates:3, accepted:1, buyShares:2, sellShares:0, details:["이전 요약"],
};
const show = markets => panel({permission:"자율 주문 허용", heartbeat:"서버 작업 확인", markets});
const progress = market => ({
  headline:"일부 체결", tone:"running", notes:["매도 보류 · <근거>"],
  steps:["후보 선정", ...(market === "US" ? ["구매력 조회", "GPT 판단"] : ["GPT 판단", "구매력 조회"]),
    "주문 접수", "체결"].map((label,i) => ({
    key:String(i), label, status:i === 4 ? "부분 체결" : "완료", tone:i === 4 ? "running" : "done",
    detail:i === 4 ? "2 / 5주" : "", at:i === 4 ? "2026-12-28T15:04:03Z" : null,
  })),
});

test("historical buying power does not claim today's GPT is still pending or mix in its picks", () => {
  const power = {day:"2026-12-24", total:1, verified:1, buyable:1, status:"stale", reviewed:false};
  const display = fields => panel({markets:[], usBuyingPower:{...power,...fields}},true);
  for (const reviewed of [true,false]) {
    const html = display({previousDay:true,reviewed,selectedBuys:2});
    assert.match(html,/이전 거래일 구매력 기록/);
    assert.doesNotMatch(html,/장전 GPT 판단 대기|GPT 선정 매수/);
  }
  assert.match(display({}),/장전 GPT 판단 대기/);
  assert.match(display({previousDay:false,reviewed:true,selectedBuys:2}),/GPT 선정 매수 2/);
});

test("desk uses each market's own step order, Korean calendar date and fill evidence", () => {
  const html = show(["KR","US"].map(market => ({...base,market,progress:progress(market)})));
  assert.match(html,/국내.*후보 선정.*GPT 판단.*구매력 조회.*주문 접수.*체결.*미국.*후보 선정.*구매력 조회.*GPT 판단.*주문 접수.*체결/);
  assert.match(html,/부분 체결.*12\.\s*29\.\s*00:04:03 KST.*2 \/ 5주/);
  assert.equal(html.match(/<time /g)?.length,2);
  assert.equal(html.match(/aria-current="step"/g)?.length,2);
  assert.match(html,/매도 보류 · &lt;근거>/);
  assert.doesNotMatch(html,/이전 판단|이전 요약/);
});

test("a held stage has no active indicator and an older market summary still renders", () => {
  const held = {headline:"주문 보류", tone:"held", notes:[],
    steps:[{key:"power",label:"구매력 조회",status:"보류",tone:"held",detail:"수량 < 1주",at:"invalid"}]};
  const html = show([{...base,market:"KR",progress:held},{...base,market:"US"}]);
  assert.match(html,/자율 주문 허용.*서버 작업 확인.*주문 보류.*수량 &lt; 1주.*다음 장전 판단/);
  assert.match(html,/미국.*이전 판단.*자동 주문 접수.*1건.*이전 요약/);
  assert.doesNotMatch(html,/aria-current|<time |Invalid Date/);
});
