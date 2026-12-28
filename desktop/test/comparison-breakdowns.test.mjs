import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { versionResults } from "../src/comparison-cohorts.ts";

const five = {kind:"buy",horizon:5,total:7,stockCount:5,paired:4,stockPct:3,relativePct:-0.8};
const twenty = {...five,horizon:20,stockCount:0,paired:0,stockPct:null,relativePct:null};
const item = {axis:"model",key:"model-a",label:"검토 모델",split:"review",sessions:3,groups:[five,twenty]};
const breakdowns = [
  item,
  {...item,split:"holdout",sessions:1,groups:[{...five,stockPct:-1,total:2,stockCount:1,paired:0,relativePct:null}]},
  {...item,axis:"strategy",key:"s2",split:"pending"},
  {...item,axis:"prompt",key:"p1",groups:[{...five,kind:"hold"}]},
  {...item,axis:"prompt",key:"p2",groups:[{...five,kind:"unselected"}]},
];
test("the same model's review and holdout figures remain independent", () => {
  const review = versionResults(breakdowns,"model","review",5);
  const holdout = versionResults(breakdowns,"model","holdout",5);
  assert.deepEqual(review,[{...item,groups:[five]}]);
  assert.deepEqual(holdout,[breakdowns[1]]);
  assert.deepEqual(versionResults(breakdowns,"model","pending",5),[]);
  assert.deepEqual(versionResults(breakdowns,"model","review",20)[0].groups,[twenty]);
  assert.equal(item.groups.length,2);
});

test("separate version keys preserve the prompt mix, unassigned strategy sessions and absent results", () => {
  assert.deepEqual(versionResults(breakdowns,"prompt","review",5).map(v=>[v.key,v.groups[0].kind]),
    [["p1","hold"],["p2","unselected"]]);
  assert.equal(versionResults(breakdowns,"strategy","pending",5)[0].key,"s2");
  assert.deepEqual(versionResults(undefined,"model","review",5),[]);
  const ui = readFileSync(new URL("../src/ComparisonCohorts.tsx",import.meta.url),"utf8");
  assert.match(ui,/시간순/);
  assert.match(ui,/A\/B/);
  assert.match(ui,/관찰값/);
});
