import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { type IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  authorized, browserOrigin, endBrowserSession, openBrowserSession, resumeBrowserSession, revoke,
} from '../src/auth.ts';

const origin = 'https://desk.example:9444';
const password = 'temporary-test-owner';
const request = (cookie = '', from = origin, host = new URL(from).host) =>
  ({ headers: { origin: from, host, cookie } }) as IncomingMessage;

// Keep only the hash and absolute deadline, like browser_sessions in PostgreSQL.
// Return even stale rows to test the application deadline independently of SQL.
async function fixture(t: TestContext, remember = true) {
  const file = join(tmpdir(), 'kis-owner-' + randomUUID());
  await writeFile(file, password, { flag: 'wx' });
  const old = process.env.OWNER_PASSWORD_FILE;
  process.env.OWNER_PASSWORD_FILE = file;
  t.after(async () => {
    if (old === undefined) delete process.env.OWNER_PASSWORD_FILE;
    else process.env.OWNER_PASSWORD_FILE = old;
    await unlink(file);
  });
  const rows = new Map<string, Date>();
  const store = {
    async query(sql: string, [key, expires]: [string?, Date?] = []) {
      if (sql.startsWith('INSERT')) rows.set(key!, expires!);
      else if (sql.startsWith('DELETE') && key) rows.delete(key);
      else if (sql.startsWith('SELECT')) return { rows: rows.has(key!) ? [{ expires_at: rows.get(key!) }] : [] };
      return { rows: [] };
    },
  } as unknown as Parameters<typeof openBrowserSession>[0];
  const response = new ServerResponse(request());
  const session = await openBrowserSession(store, origin, response, password, remember);
  t.after(() => revoke(session.token));
  const header = String(response.getHeader('Set-Cookie'));
  const cookie = header.split(';')[0];
  return { store, rows, file, session, header, cookie, req: request('other=1; ' + cookie) };
}

test('browser login requires an exact HTTPS origin and port, except for loopback development', () => {
  for (const value of [origin, 'http://127.0.0.1:8080', 'http://[::1]:8080', 'http://localhost']) {
    assert.equal(browserOrigin(request('', value)), value);
  }
  assert.equal(browserOrigin(request('', origin, 'desk.example:8443')), null);
  for (const value of ['', 'null', 'http://desk.example:9444', origin + '/', 'https://user@desk.example:9444']) {
    assert.equal(browserOrigin(request('', value, 'desk.example:9444')), null);
  }
});

for (const remember of [false, true]) {
  test('browser restore keeps a fixed ' + (remember ? '7-day' : '12-hour') + ' deadline across restarts', async (t) => {
    const start = Date.UTC(2026, 11, 1);
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const { store, rows, session, header, req } = await fixture(t, remember);
    const { token, device, expiresAt } = session;
    assert.equal(expiresAt, start + (remember ? 7 * 24 : 12) * 3600_000);
    assert.deepEqual([...rows.keys()], [createHash('sha256').update(token).digest('hex')]);
    assert.match(header, /; Path=\/api\/browser-session; HttpOnly; SameSite=Strict; Secure/);
    if (remember) assert.match(header, /; Max-Age=604800/);
    else assert.doesNotMatch(header, /Max-Age|Expires/i);
    for (const value of [password, token, device]) assert.ok(!header.includes(value));
    assert.ok(authorized(token, 'owner'));
    revoke(token); // a container restart clears the in-memory session
    assert.ok(!authorized(token));
    t.mock.timers.setTime(expiresAt - 1);
    assert.deepEqual(await resumeBrowserSession(store, req, device), { token, expiresAt });
    assert.ok(authorized(token, 'owner'));
    t.mock.timers.setTime(expiresAt);
    assert.ok(!authorized(token));
    assert.equal(await resumeBrowserSession(store, req, device), null);
  });
}

test('restoration requires matching cookie, device, origin and current owner password', async (t) => {
  const { store, file, session, req, cookie } = await fixture(t);
  revoke(session.token);
  const restore = (r: IncomingMessage, device: unknown) => resumeBrowserSession(store, r, device);
  assert.equal(await restore(request(), session.device), null);
  assert.equal(await restore(request(cookie.split('=')[0] + '=' + 'A'.repeat(43)), session.device), null);
  assert.equal(await restore(request(cookie, 'https://desk.example:8443'), session.device), null);
  for (const device of [undefined, {}, 'short', 'A'.repeat(43), session.token]) {
    assert.equal(await restore(req, device), null);
  }
  for (const replacement of ['changed-password', '']) {
    await writeFile(file, replacement);
    assert.equal(await restore(req, session.device), null);
  }
  assert.ok(!authorized(session.token));
});

test('logout after restart revokes the persistent row and rejects a saved browser session', async (t) => {
  const { store, rows, session, req } = await fixture(t);
  revoke(session.token);
  const response = new ServerResponse(req);
  await endBrowserSession(store, req, response, session.token);
  assert.match(String(response.getHeader('Set-Cookie')), /=; Path=\/api\/browser-session; .*Max-Age=0/);
  assert.equal(rows.size, 0);
  assert.equal(await resumeBrowserSession(store, req, session.device), null);
  assert.ok(!authorized(session.token));
});
