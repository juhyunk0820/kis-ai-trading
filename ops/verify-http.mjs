import assert from 'node:assert/strict';

const [base = 'http://127.0.0.1:18765', stage = 'development'] = process.argv.slice(2);
const url = new URL(base);
assert.equal(url.hostname, '127.0.0.1', 'Only call an isolated loopback stack');
assert.ok(['development','production'].includes(stage));
const endpoint = (path, options) => fetch(new URL(path, url), {signal: AbortSignal.timeout(8000), ...options});
const post = (path, payload) => endpoint(path, {
  method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload)
});
const health = await endpoint('/health');
assert.equal(health.status, 200);
assert.equal((await health.json()).mode, 'fixture');
assert.equal((await endpoint('/api/snapshot')).status, 401);
assert.equal((await endpoint('/api/lab/reports')).status, 401);
assert.equal((await post('/api/session',{password:'not-an-owner-password'})).status, 401);
const info = await (await endpoint('/api/session-info')).json();
assert.equal(info.demo, stage === 'development');
const session = await post('/api/demo-session',{});
if (stage === 'production') {
  assert.equal(session.status, 403);
} else {
  assert.equal(session.status, 200);
  const {token} = await session.json();
  assert.ok(typeof token === 'string' && token.length > 20);
  const headers = {authorization: 'Bearer ' + token};
  const snapshot = await endpoint('/api/snapshot',{headers});
  assert.equal(snapshot.status, 200);
  const account = await snapshot.json();
  assert.equal(account.mode,'fixture');
  assert.ok(Number.isFinite(account.navKrw) && account.navKrw > 0);
  assert.ok(account.holdings.length && account.history.length);
  assert.equal(account.dailySchedule.length, 3);
  assert.equal((await endpoint('/api/lab/reports',{headers})).status, 401);
  assert.equal((await endpoint('/api/logout',{method:'POST',headers})).status,200);
  assert.equal((await endpoint('/api/snapshot',{headers})).status,401);
}
console.log(stage+' fixture HTTP, authorization and mode isolation checks passed.');
