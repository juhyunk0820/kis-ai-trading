import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {syntheticEvaluation} from "../../src/evaluation-fixture.ts";
import {linkOutcomes, scoreOutcomes} from "../../src/evaluation.ts";
import {HttpError, request} from "../src/connection.ts";
import {ownerPages} from "../src/desk-navigation.ts";
import {decisionKind, decisionReason, evaluationPath, execution, money, pageSize, pct, sample, states} from "../src/evaluation-text.ts";

const input = syntheticEvaluation();
const data = scoreOutcomes(input, linkOutcomes(input));
const by = key => data.records.find(r => r.kind === key);

test("trading desk, journal, menu and evaluation page require the same owner capability", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(ownerPages.has("AI 판단 평가"));
  assert.match(app, /items.filter\(\(item\) => !ownerPages.has\(item\) \|\| data\?\.canManageStrategy === true\)/);
  assert.match(app, /onEvaluation=\{data\.canManageStrategy === true .*change\("AI 판단 평가", \{market, day\}\)/);
  assert.match(app, /data\.canManageStrategy === true && <Button .*change\("AI 판단 평가"\)/);
  assert.match(app, /data\.canManageStrategy === true && page === "AI 판단 평가" && \(\s*<EvaluationView/);
});

test("evaluation filter and page carry a bearer session and lock the next page to the current release", async t => {
  const filter = {market:"US", day:"2026-11-02", kind:"market_hold"};
  assert.equal(evaluationPath({}, 0, "old"), "/api/evaluations?offset=0&limit=" + pageSize);
  const path = evaluationPath(filter, pageSize, "old&stale");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.headers.Authorization, "Bearer owner");
    assert.equal(init.body, undefined);
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
      ...filter, offset:String(pageSize), limit:String(pageSize), revision:"old&stale",
    });
    return new Response("", {status:409});
  });
  await assert.rejects(request("https://example.invalid", path, "owner"), e => e instanceof HttpError && e.status === 409);
});

test("actual synthetic report distinguishes directional outperformance, execution and realized loss", () => {
  const sale = by("sell");
  assert.deepEqual(sale.levels.map(l => l.h), [1, 5, 20]);
  assert.equal(pct(sale.levels[1].relative, true), "+7.00%p");
  assert.equal(pct(sale.levels[1].mark), "+5.94%");
  assert.equal(money(sale.realized, sale.market), "-26 USD");
  assert.equal(execution(by("buy")), "잔량 취소 · 체결 3/5주");
  assert.equal(execution({...sale, order:null, blocked:"budget"}), "공통 예산 초과");
  assert.match(execution({...sale, order:{...sale.order, directed:true}}), /오너 개입/);
  assert.match(sample(data.stats[1]), /산출 2\/2건 · 판단일 1일/);
});

test("holds, omitted picks, invalid responses and unavailable measurements stay distinct", () => {
  assert.equal(decisionKind(by("hold")), "종목 보류 · 매수");
  assert.match(decisionKind(by("market_hold")), /^시장 보류/);
  assert.equal(decisionReason(by("hold")), "실적 발표 대기");
  assert.match(decisionReason(by("unselected")), /제안이나 명시적인 보류가 없었습니다/);
  assert.match(decisionReason({kind:"invalid"}), /집계에서 제외/);
  assert.equal(states[by("hold").levels[1].state], "관찰 전용");
  assert.equal(pct(by("hold").levels[1].relative), "—");
  assert.equal(money(null, "KR"), "—");
  assert.equal(pct(0), "0.00%");
});

test("an unresolved AI link never displays a stale receipt as a successful execution", () => {
  const sale = by("sell");
  const order = {...sale.order,status:"filled",receipt:true,quantity:2,filled:2};
  for (const [executionState, expected] of [["unlinked","연결 미확인"],["unconfirmed","미확정"],["unobserved","주문 기록 없음"]]) {
    const status = execution({...sale, executionState,order});
    assert.match(status,new RegExp(expected));
    assert.doesNotMatch(status,/2\/2|전량/);
  }
  assert.match(execution({...sale, executionState:"accepted",order:{...order,status:"open",filled:0}}), /접수.*0\/2/);
  assert.match(execution({...sale, executionState:undefined,order}), /전량 체결/);
});
