import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

assert.equal(process.env.APP_MODE, 'fixture', 'Run only inside a disposable fixture app container');
const base = 'http://127.0.0.1:8080';
const token = randomBytes(32).toString('hex');
const tokenFile = process.env.LAB_REPORT_TOKEN_FILE || join(process.env.DATA_DIR, 'lab-report-token');
const request = (path, method = 'GET', bearer = token) => fetch(new URL(path, base), {
  method, headers: { authorization: 'Bearer ' + bearer }, signal: AbortSignal.timeout(5000),
});

await writeFile(tokenFile, token, { flag: 'wx', mode: 0o600 });
try {
  const response = await request('/api/lab/reports');
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload), ['reports']);
  assert.ok(Array.isArray(payload.reports));
  assert.equal((await request('/api/lab/reports', 'POST')).status, 405);
  assert.equal((await request('/api/lab/reports', 'GET', randomBytes(32).toString('hex'))).status, 401);
  assert.equal((await request('/api/snapshot')).status, 401);
  assert.equal((await request('/api/strategy/KR')).status, 401);
  assert.equal((await request('/api/archive/questions')).status, 401);
  assert.equal((await request('/api/threads')).status, 401);
  assert.equal((await request('/api/chat-actions/1/confirm', 'POST')).status, 401);
  assert.equal((await request('/api/market/US/AAPL')).status, 401);
  assert.equal((await request('/api/control', 'POST')).status, 401);
} finally {
  await unlink(tokenFile);
}
assert.equal((await request('/api/lab/reports')).status, 401);
console.log('Fixture report reader accepts only its scoped GET and closes access when the credential is removed.');
