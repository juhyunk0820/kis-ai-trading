// Private, ephemeral PostgreSQL. The host exposes only a random loopback port.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

import { fixtures } from './ax-benchmark-fixtures.mjs';

const image = (await readFile(new URL('../compose.yaml', import.meta.url), 'utf8'))
  .match(/image:\s*(pgvector\/pgvector:[\w.-]+@sha256:[a-f0-9]{64})/)?.[1];
assert.ok(image, 'Expected the project pgvector digest in compose.yaml');
const password = randomUUID();
const docker = (...args) => execFileSync('docker', args, {
  windowsHide: true, encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password },
}).trim();

export async function withAxFixture(run) {
  const id = docker('run', '--rm', '-d', '--pull=never', '--tmpfs', '/var/lib/postgresql/data',
    '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=ax_eval', image);
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    const address = docker('port', id, '5432/tcp');
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    process.env.APP_MODE = 'fixture';
    process.env.DEPLOY_ENV = 'development';
    delete process.env.DB_PASSWORD_FILE;
    process.env.DATABASE_URL = 'postgresql://postgres:' + password + '@' + address + '/ax_eval';
    for (let attempt = 0; ; attempt++) {
      try { docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'ax_eval'); break; }
      catch (error) { if (attempt >= 45) throw error; await pause(500); }
    }
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      await db.query(fixtures);
      await run(db);
    } finally { await db.end(); }
  } finally { docker('stop', '-t', '2', id); }
}
