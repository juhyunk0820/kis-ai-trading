import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';
import { formula, linkOutcomes, scoreOutcomes } from '../src/evaluation.ts';
import { advanceEvaluation, freezeInputs, publishEvaluation, readEvaluation } from '../src/evaluation-store.ts';
import { dueAfter, evaluationRefresh } from '../src/evaluation-service.ts';
import type { EvaluationInput } from '../src/evaluation-types.ts';

async function workspace(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'kis-evaluation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const score = (input: EvaluationInput) => scoreOutcomes(input, linkOutcomes(input));
const cli = (stage: string, directory: string, arg: string) =>
  promisify(execFile)(process.execPath, ['src/evaluation-cli.ts', stage, directory, arg]);

test('application publishes only checked results, never intermediate inputs, and separates modes', async t => {
  const dir = await workspace(t);
  const input = syntheticEvaluation();
  const result = score(input);
  assert.equal(await readEvaluation(dir), null);
  await assert.rejects(publishEvaluation(dir, input, { ...result, records: [] }));
  assert.equal(await readEvaluation(dir), null);
  const revision = await publishEvaluation(dir, input, result);
  assert.match(revision, /^[0-9a-f]{64}$/);
  assert.deepEqual(await readEvaluation(dir), { revision, result });
  assert.deepEqual((await readdir(dir)).sort(), ['mode','published']);
  const paper = { ...input, mode: 'paper' as const, asOf: '2026-12-05T01:00:00Z' };
  await assert.rejects(publishEvaluation(dir, paper, score(paper)), /Conflicting/);
  assert.equal((await readEvaluation(dir))?.revision, revision);
});

test('atomic publication tolerates retries and rejects conflicting or stale runs', async t => {
  const dir = await workspace(t);
  const input = syntheticEvaluation();
  const result = score(input);
  const publish = (i: EvaluationInput) => publishEvaluation(dir, i, score(i));
  const [a,b] = await Promise.all([publish(input), publish({ ...input, other:{ external:0, rule:0, owner:0 } })]);
  assert.equal(a, b);
  const correction = structuredClone(input);
  correction.prices[1].close += 1;
  await assert.rejects(publish(correction), /Conflicting/);
  assert.deepEqual((await readEvaluation(dir))?.result, result);

  correction.asOf = '2026-12-05T02:00:00Z';
  const revised = await publish(correction);
  assert.notEqual(a, revised);
  await assert.rejects(publish({ ...input, asOf: '2026-12-05T01:00:00Z' }), /Stale/);
  assert.equal(await publish(input), a);
  assert.deepEqual(await readEvaluation(dir), { revision: revised, result: score(correction) });
  assert.equal((await readdir(join(dir, 'published'))).length, 2);
});

test('only one of two different results at the same cutoff can become visible', async t => {
  const dir = await workspace(t);
  const a = syntheticEvaluation(), b = syntheticEvaluation();
  b.prices[1].close++;
  const attempts = await Promise.allSettled([a,b].map(input => publishEvaluation(dir, input, score(input))));
  const winners = attempts.filter(a => a.status === 'fulfilled');
  assert.equal(winners.length, 1);
  assert.equal((await readEvaluation(dir))?.revision, winners[0].value);
});

test('readers ignore interrupted writes and reject a modified published result', async t => {
  const dir = await workspace(t);
  const input = syntheticEvaluation();
  const revision = await publishEvaluation(dir, input, score(input));
  const published = join(dir, 'published');
  const [key] = await readdir(published);
  await mkdir(join(published, '.pending-interrupted'));
  assert.equal((await readEvaluation(dir))?.revision, revision);
  const file = join(published, key, 'record.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  record.result.records = [];
  await writeFile(file, JSON.stringify(record));
  await assert.rejects(readEvaluation(dir), /Damaged evaluation publication/);
});

test('scheduled first and delayed checks respect both markets, shortened sessions and closed weekends', () => {
  const due = (now:string) => new Date(dueAfter(new Date(now))).toISOString();
  assert.equal(due('2026-11-27T18:30Z'),'2026-11-27T18:30:00.000Z');
  assert.equal(due('2026-11-28T00:00Z'),'2026-11-28T00:00:00.000Z');
  assert.equal(due('2026-12-05T02:59Z'),'2026-12-04T21:30:00.000Z');
  assert.equal(due('2026-12-06T22:00Z'),'2026-12-05T03:00:00.000Z');
  assert.equal(due('2026-12-07T07:00Z'),'2026-12-07T07:00:00.000Z');
  assert.equal(due('2026-12-07T12:30Z'),'2026-12-07T12:30:00.000Z');
});

test('scheduled checks retain unchanged bytes and only publish delayed changes once', async t => {
  const dir=await workspace(t);
  const input:EvaluationInput={...syntheticEvaluation(),mode:'paper'};
  const options={skipUnchanged:true};
  const original=await publishEvaluation(dir,input,score(input),options);
  let calls=0;
  const refresh=evaluationRefresh(dir,'paper',async()=>{
    calls++;
    await publishEvaluation(dir,input,score(input),options);
  });
  const check=async (at:string)=>{
    input.asOf=new Date(at).toISOString();
    return refresh(new Date(at));
  };
  const initial=await check('2026-12-05T02:59Z');
  assert.equal(calls,0);
  assert.equal((await check('2026-12-05T03:00Z')).revision,original);
  assert.equal((await check('2026-12-05T03:15Z')).result,initial.result,'reuses the verified object');
  assert.equal((await check('2026-12-06T13:00Z')).stale,false);
  assert.equal(calls,1);
  assert.equal((await readdir(join(dir,'published'))).length,1);
  await check('2026-12-07T07:00Z');
  input.prices[1].close++;
  const corrected=await check('2026-12-07T12:30Z');
  assert.notEqual(corrected.revision,original);
  assert.equal(corrected.result.asOf,input.asOf);
  assert.equal((await check('2026-12-07T12:45Z')).result,corrected.result);
  assert.equal(calls,3);
  assert.equal((await readdir(join(dir,'published'))).length,2);
});

test('an owner correction can force a fresh publication before the next exchange closes',async t=>{
  const dir=await workspace(t);
  const input:EvaluationInput={...syntheticEvaluation(),mode:'paper'};
  const first=await publishEvaluation(dir,input,score(input));
  input.asOf='2026-12-05T01:00:00Z';
  input.portfolio=[{day:'2026-12-01',navKrw:1000,fx:null,fxSource:null,usdExposure:false,
    costsIncluded:true,riskFreeDaily:null,externalKrw:0,flowAtEnd:true}];
  const refresh=evaluationRefresh(dir,'paper',()=>publishEvaluation(dir,input,score(input)));
  const now=new Date(input.asOf);
  assert.equal((await refresh(now)).revision,first);
  assert.notEqual((await refresh(now,true)).revision,first);
});

test('a damaged newest publication falls back to a verified older release and can recover', async t => {
  const dir=await workspace(t);
  const input:EvaluationInput={...syntheticEvaluation(),mode:'paper'};
  const first=await publishEvaluation(dir,input,score(input));
  input.asOf='2026-12-05T01:00:00Z';
  const second=await publishEvaluation(dir,input,score(input));
  const refresh=evaluationRefresh(dir,'paper',async()=>{ throw Error('worker unavailable'); });
  const now=new Date('2026-12-05T01:30Z');
  assert.equal((await refresh(now)).revision,second);
  const key=(await readdir(join(dir,'published'))).sort().at(-1)!;
  await writeFile(join(dir,'published',key,'record.json'),'{');
  const fallback=await refresh(now);
  assert.equal(fallback.revision,first);
  assert.equal(fallback.stale,true);
  assert.equal((await refresh(new Date('2026-12-05T03:00Z'))).stale,true);
  await assert.rejects(evaluationRefresh(dir,'live',async()=>{})(now), /Wrong evaluation store/);
  input.asOf='2026-12-05T03:15:00Z';
  const recovered=await publishEvaluation(dir,input,score(input),{skipUnchanged:true});
  const restored=await refresh(new Date(input.asOf));
  assert.equal(restored.revision,recovered);
  assert.equal(restored.stale,false);
});

test('the five CLI steps resume a frozen input, require validation and match the standalone evaluator', async t => {
  const dir = await workspace(t);
  const input = syntheticEvaluation();
  const path = join(dir, 'snapshot.json');
  await writeFile(path, JSON.stringify(input));
  const frozen = JSON.parse((await cli('freeze_inputs', dir, path)).stdout);
  const { revision } = frozen;
  assert.deepEqual(frozen, { revision, stage:'freeze_inputs', formula });
  await writeFile(path, 'invalidated source');
  for (const stage of ['link_outcomes','score_horizons']) await cli(stage, dir, revision);
  await assert.rejects(cli('publish_revision', dir, revision));
  await cli('validate_results', dir, revision);
  assert.equal(await readEvaluation(dir), null);
  await cli('publish_revision', dir, revision);
  assert.deepEqual(await readEvaluation(dir), { revision, result: score(input) });
  await writeFile(path, JSON.stringify(input));
  const replay = await cli('run', dir, path);
  assert.deepEqual(JSON.parse(replay.stdout), { revision, stage:'run', formula });
  assert.equal((await readdir(join(dir, 'published'))).length, 1);
});

test('invalid revisions, tampering and invalid JSON cannot publish or leak input in CLI logs', async t => {
  const dir = await workspace(t);
  const input = syntheticEvaluation();
  await assert.rejects(freezeInputs(dir, {...input, asOf:'2026-02-31T00:00:00Z'}));
  await assert.rejects(advanceEvaluation(dir, '../outside', 'link_outcomes'), /Invalid evaluation revision/);
  const revision = await freezeInputs(dir, input);
  const path = join(dir, 'runs', revision, 'input', 'record.json');
  const raw = JSON.parse(await readFile(path, 'utf8'));
  raw.data.prices[1].close++;
  await writeFile(path, JSON.stringify(raw));
  await assert.rejects(advanceEvaluation(dir, revision, 'link_outcomes'), /Damaged/);
  await writeFile(path, 'sensitive-test-marker');
  await assert.rejects(cli('run', dir, path), error => {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    assert.equal(stdout, '');
    assert.doesNotMatch(stderr, /sensitive-test-marker|record\.json/);
    return true;
  });
  assert.equal(await readEvaluation(dir), null);
});
