import assert from "node:assert/strict";
import test from "node:test";
import {toForm, parseForm} from "../src/strategy-form.ts";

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
