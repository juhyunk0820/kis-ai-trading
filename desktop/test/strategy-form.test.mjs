import assert from "node:assert/strict";
import test from "node:test";
import {toForm, parseForm, scoringForm, defaultScoring, usSharesLine} from "../src/strategy-form.ts";

test("USD 0, KIS 확인 수량과 환전 후 참고 수량을 구분하고 누락은 0주로 표시하지 않는다", () => {
  assert.equal(usSharesLine({estimatedCashShares:0,brokerBuyableShares:3,afterExchangeShares:7}),
    "KIS 매수 가능 3주 · 환전 후 참고 7주 · 달러만 0주");
  assert.equal(usSharesLine({estimatedCashShares:0}), "KIS 매수 가능 미확인 · 환전 후 참고 미확인 · 달러만 0주");
  assert.equal(usSharesLine({estimatedCashShares:null,brokerBuyableShares:0,afterExchangeShares:4}),
    "KIS 매수 가능 0주 · 환전 후 참고 4주 · 달러만 미확인");
});

const saved = {
  limit: 40, ranking: "abs_change", preferHeld: true, maxAgeDays: 8, minChangePct: null, maxChangePct: null, minVolume: null,
  prompt: "  보유량 확인\n보류도 허용  ", considerations: "뉴스의 시점 확인", ruleMatch: "any",
  rules: [{field: "changePct", op: "gte", value: -1.5}, {field: "heldQty", op: "eq", value: 0}],
};
test("saved settings preserve exact prompt, operators, zero and null when opened in the editor", () => {
  assert.deepEqual(parseForm(toForm(saved)), {settings: saved});
  const changed = {...toForm(saved), minChangePct: "0", minVolume: "0", considerations: ""};
  assert.deepEqual(parseForm(changed).settings, {...saved, minChangePct: 0, minVolume: 0, considerations: ""});
});
test("weighted ranking uses market-local edits, relative integer weights and restores only scoring", () => {
  const kr = toForm(saved);
  const us = toForm(saved);
  kr.ranking = "weighted";
  assert.deepEqual(parseForm(kr).settings, {...saved, ranking: "weighted", scoring: defaultScoring});
  kr.scoring.weights.news = "0";
  kr.scoring.weights.liquidity = "100";
  kr.scoring.lookback = "60";
  kr.scoring.newsDays = "1";
  const parsed = parseForm(kr).settings;
  assert.deepEqual(parsed.scoring, {weights: {...defaultScoring.weights, news: 0, liquidity: 100}, lookback: 60, newsDays: 1});
  assert.deepEqual(parseForm(toForm(parsed)).settings, parsed);
  assert.deepEqual(parseForm({...toForm(parsed), ranking: "volume"}).settings, {...parsed, ranking: "volume"});
  assert.deepEqual(us.scoring, scoringForm());
  assert.deepEqual(parseForm(us).settings, saved);
  assert.deepEqual(parseForm({...kr, scoring: scoringForm()}).settings, {...saved, ranking: "weighted", scoring: defaultScoring});
});
test("weighted ranking rejects zero totals and invalid analysis windows before any request", () => {
  const form = toForm({...saved, ranking: "weighted"});
  const scoring = form.scoring;
  const weights = scoring.weights;
  const zero = Object.fromEntries(Object.keys(weights).map(key => [key, "0"]));
  for (const patch of [
    {weights: zero}, ...["", "-1", "0.1", "101", "Infinity"].map(trend => ({weights: {...weights, trend}})),
    ...["4", "61", "", "5.5"].map(lookback => ({lookback})),
    ...["0", "31", "", "1.5"].map(newsDays => ({newsDays})),
  ]) assert.ok(parseForm({...form, scoring: {...scoring, ...patch}}).error);
  assert.ok(parseForm({...form, scoring: {...scoring, weights: {...zero, financial: "1"}, lookback: "5", newsDays: "30"}}).settings);
});
test("reject invalid numbers, incomplete rules, invalid prompt or inconsistent bounds before model tests and saving", () => {
  const base = toForm(saved);
  for (const changed of [
    {limit: "0"}, {limit: "201"}, {limit: "1.5"}, {limit: ""}, {maxAgeDays: "31"},
    {minChangePct: "-101"}, {minChangePct: "1", maxChangePct: "0"}, {minVolume: "1.5"},
    {minVolume: "9007199254740992"}, {maxChangePct: "Infinity"}, {minVolume: "garbage"},
    {rules: [{...base.rules[0], value: ""}]}, {rules: Array(17).fill(base.rules[0])},
    {prompt: "  \n "}, {prompt: "x".repeat(4001)}, {prompt: "wrong" + String.fromCharCode(0xd800)},
    {considerations: "x".repeat(2001)},
  ]) assert.ok(parseForm({...base, ...changed}).error, JSON.stringify(changed));
});
