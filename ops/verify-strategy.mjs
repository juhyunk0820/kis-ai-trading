// Execute inside a development fixture app. This only reads that fixture's mounted owner credential.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

assert.equal(process.env.APP_MODE, 'fixture');
assert.equal(process.env.DEPLOY_ENV, 'development');
const base = 'http://127.0.0.1:8080';
function call(path, token, input) {
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (input !== undefined) headers['content-type'] = 'application/json';
  return fetch(base + path, {
    method: input === undefined ? 'GET' : 'POST', headers,
    body: input === undefined ? undefined : JSON.stringify(input), signal: AbortSignal.timeout(10000),
  });
}
async function ok(path, token, input) {
  const res = await call(path, token, input);
  assert.equal(res.status, 200, path + ' returned ' + res.status);
  return res.json();
}
const password = (await readFile(process.env.OWNER_PASSWORD_FILE, 'utf8')).trim();
const owner = (await ok('/api/session', null, {password})).token;
const demo = (await ok('/api/demo-session', null, {})).token;
const kr = '/api/strategy/KR', us = '/api/strategy/US';
let initial, saved;
try {
  assert.equal((await ok('/api/snapshot', owner)).canManageStrategy, true);
  assert.equal((await ok('/api/snapshot', demo)).canManageStrategy, false);
  for(const endpoint of ['/api/evaluation-summary','/api/evaluations','/api/evaluations/unknown']){
    assert.equal((await call(endpoint,null)).status,401);
    assert.equal((await call(endpoint,demo)).status,403);
    assert.equal((await call(endpoint,owner,{})).status,405);
  }
  const page=await ok('/api/evaluations?market=US&kind=buy&limit=1',owner);
  assert.equal(page.total,1);
  assert.equal(page.records[0].symbol,'NVDA');
  assert.equal(page.records[0].avg,101);
  assert.equal(page.records[0].order.filled,3);
  assert.equal(page.revision,(await ok('/api/evaluation-summary',owner)).revision);
  assert.equal((await ok('/api/evaluations/'+encodeURIComponent(page.records[0].id),owner)).record.name,'엔비디아');
  assert.equal((await call('/api/evaluations?revision=stale',owner)).status,409);
  assert.equal((await call('/api/evaluations?limit=-1',owner)).status,400);
  // The real purchasing-power endpoint cannot be used on fixture accounts.
  for (const [session,code] of [[null,401],[demo,403],[owner,403]])
    assert.equal((await call(us+'/power',session,{})).status,code);
  for (const [path,input] of [[kr,undefined],[kr,{}],[kr+'/preview',{}],[kr+'/test',{}]]) {
    assert.equal((await call(path,null,input)).status, 401);
    assert.equal((await call(path,demo,input)).status, 403);
  }
  initial = await ok(kr, owner);
  const other = await ok(us, owner);
  const draft = {
    ...initial.settings, limit:1, preferHeld:false, minVolume:null, minChangePct:null, maxChangePct:null,
    ranking:'volume', maxAgeDays:8, ruleMatch:'all', rules:[{field:'close',op:'gt',value:0}],
    prompt:'종목별 판단의 이유를 설명해 주세요.', considerations:'합성 계좌의 거래량을 확인합니다.',
  };
  const before = await ok('/api/snapshot', owner);
  const preview = await ok(kr+'/preview', owner, {settings:draft});
  assert.equal(preview.fixture, true);
  assert.equal(preview.market,'KR');
  assert.ok(preview.instructions.includes(draft.prompt) && preview.instructions.includes(draft.considerations));
  assert.equal(preview.input.inputs.length, 1);
  assert.equal((await call(kr+'/test', owner, {settings:draft})).status,400);
  const decision = await ok(kr+'/test', owner, {settings:draft,confirmed:true});
  assert.equal(decision.simulated,true);
  assert.ok(Array.isArray(decision.picks));
  assert.deepEqual(await ok(kr,owner), initial);
  const after = await ok('/api/snapshot', owner);
  assert.deepEqual(after.candidates, before.candidates);
  assert.deepEqual(after.orders, before.orders);
  saved = await ok(kr,owner,{expectedVersion:initial.version,settings:draft});
  assert.equal(saved.version,initial.version+1);
  assert.deepEqual((await ok(kr,owner)).settings, draft);
  assert.equal((await call(kr,owner,{expectedVersion:initial.version,settings:draft})).status,409);
  assert.equal((await call(kr,owner,{expectedVersion:saved.version,settings:{...draft,limit:0}})).status,400);
  assert.equal((await ok(kr,owner,{expectedVersion:saved.version,settings:draft})).version,saved.version);
  assert.deepEqual(await ok(us,owner),other);
  console.log('Owner strategy access, independent markets, draft preview, simulated decision, no orders, save and edit conflict passed.');
} finally {
  try {
    if (saved) await ok(kr,owner,{expectedVersion:saved.version,settings:initial.settings});
  } finally {
    await Promise.all([call('/api/logout',owner,{}),call('/api/logout',demo,{})]);
  }
}
