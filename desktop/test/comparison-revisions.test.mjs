import assert from "node:assert/strict";
import test from "node:test";
import { request, HttpError } from "../src/connection.ts";
import { cohortPath, verifyCohort } from "../src/comparison-cohorts.ts";

const cohort = {id:"1b685aa8-20f2-4346-9009-9ff118951e7e",market:"US",digest:"a".repeat(64)};
const selected = {asOf:"2026-12-14T07:22:38.926Z",digest:"b".repeat(64)};
const detail = {cohort,sessions:[],performance:selected,revisions:[selected]};

test("a saved performance revision requires its own digest plus the frozen group identity", () => {
  assert.doesNotThrow(() => verifyCohort(cohort,detail,selected));
  assert.doesNotThrow(() => verifyCohort(cohort,{...detail,performance:null}));
  for (const patch of [{id:"other"},{market:"KR"},{digest:selected.digest}])
    assert.throws(() => verifyCohort(cohort,{...detail,cohort:{...cohort,...patch}},selected),/고정판/);
  for (const performance of [null,{...selected,digest:cohort.digest},{...selected,asOf:"2026-12-28T07:22:38Z"}])
    assert.throws(() => verifyCohort(cohort,{...detail,performance},selected),/성과판/);
});

test("the history path cannot silently fall back to a list read or a current result", () => {
  assert.equal(cohortPath(cohort.id,selected.digest),cohortPath(cohort.id) + "&revision=" + selected.digest);
  for (const key of ["","abcdef", selected.digest + "&id=other"]) assert.throws(() => cohortPath(cohort.id,key));
  assert.throws(() => cohortPath(undefined,selected.digest));
});

test("owner reads a saved result once. A revoked source never triggers another request", async t => {
  let reads = 0;
  t.mock.method(globalThis,"fetch", async (url,init) => {
    reads++;
    assert.equal(init.method,"GET");
    assert.equal(init.body,undefined);
    assert.equal(init.headers.Authorization,"Bearer owner");
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams),{id:cohort.id,revision:selected.digest});
    return Response.json({error:"근거 이용 철회"},{status:409});
  });
  await assert.rejects(request("https://example.invalid",cohortPath(cohort.id,selected.digest),"owner"),
    e => e instanceof HttpError && e.status === 409 && e.message === "근거 이용 철회");
  assert.equal(reads,1);
});
