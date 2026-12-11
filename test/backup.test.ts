import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { ObjectStore, r2Config, signV4, StoreError, validKey } from '../src/object-store.ts';

// 외부 저장소(R2): SigV4 서명, 목록·오류 해석, 밤 백업 → 복원, 30일 정리, 디스크 경보 단계.
test('SigV4: AWS 문서의 GET Object 예시와 같은 서명', () => {
  const h = signV4({
    method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { Range: 'bytes=0-9' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', date: new Date('2013-05-24T00:00:00Z'),
    region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  });
  assert.equal(h.Authorization, 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
    'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('R2 자격 형식과 키 이름 검사', () => {
  const ok = { accountId: 'a'.repeat(32), accessKeyId: 'b'.repeat(32), secretAccessKey: 'c'.repeat(64), bucket: 'kis-backup' };
  assert.equal(r2Config(ok)?.endpoint, 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com');
  assert.equal(r2Config({ ...ok, bucket: 'Bad_Bucket' }), null);
  assert.equal(r2Config({ ...ok, accountId: 'x' }), null);
  assert.equal(r2Config(undefined), null);
  assert.ok(validKey('paper/backups/2026-12-10/orders/00000.ndjson.gz'));
  assert.ok(!validKey('../x') && !validKey('/x') && !validKey('a/../b') && !validKey('한글'));
});

test('ObjectStore: 서명된 요청, 목록 이어받기, 없는 객체, 오류 코드', async () => {
  const calls: { url: string; method: string; auth: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const h = init.headers as Record<string, string>;
    calls.push({ url, method: init.method!, auth: h.Authorization });
    const u = new URL(url);
    if (u.searchParams.get('list-type') === '2') {
      const second = u.searchParams.has('continuation-token');
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${second ? 'false' : 'true'}</IsTruncated>` +
        (second ? '' : '<NextContinuationToken>t1</NextContinuationToken>') +
        `<Contents><Key>p/${second ? 'b' : 'a'}</Key><Size>3</Size><LastModified>2026-12-10T00:00:00Z</LastModified></Contents></ListBucketResult>`);
    }
    if (u.pathname.endsWith('/missing')) return new Response('', { status: 404 });
    if (u.pathname.endsWith('/denied')) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    return new Response(init.method === 'GET' ? 'abc' : '');
  }) as unknown as typeof fetch;
  const store = new ObjectStore(r2Config({ accountId: 'a'.repeat(32), accessKeyId: 'b'.repeat(32), secretAccessKey: 'c'.repeat(64), bucket: 'kis-backup' })!, fetcher);
  await store.put('p/a', new TextEncoder().encode('abc'));
  assert.match(calls[0].url, /^https:\/\/a{32}\.r2\.cloudflarestorage\.com\/kis-backup\/p\/a$/);
  assert.match(calls[0].auth, /^AWS4-HMAC-SHA256 Credential=b{32}\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.deepEqual((await store.list('p/')).map((o) => o.key), ['p/a', 'p/b']);
  assert.equal(await store.get('p/missing'), null);
  assert.equal(new TextDecoder().decode((await store.get('p/a'))!), 'abc');
  await assert.rejects(store.get('p/denied'), (e: unknown) => e instanceof StoreError && e.status === 403 && /AccessDenied/.test(e.message));
});

/** In-memory stand-in for the bucket. */
function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, body: Uint8Array) { objects.set(key, body); },
    async get(key: string) { return objects.get(key) ?? null; },
    async delete(key: string) { objects.delete(key); },
    async list(prefix: string) { return [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.length, modified: '' })); },
  };
}

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('백업 → 복원, 30일 정리, 백업 시각, 디스크 단계', { skip: !connection }, async () => {
  const namespace = 'test_backup_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: connection });
  const dir = await mkdtemp(join(tmpdir(), 'backup-'));
  await writeFile(join(dir, 'owner'), 'pw');
  process.env.APP_MODE = 'paper';
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  try {
    await pool.query('CREATE SCHEMA ' + namespace);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + namespace);
    process.env.DATABASE_URL = url.href;
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      const b = await import('../src/backup.ts');
      const { axTool } = await import('../src/ax-registry.ts');
      assert.ok(axTool('storage_status'));
      const store = memoryStore();
      // Rows with awkward values: quotes, newlines, json, numeric precision, nulls.
      await db.query(`INSERT INTO app_events(kind,severity,title,body,data) SELECT 'test.row','info','행 '||g,E'줄\\n"따옴표"',jsonb_build_object('g',g,'n',0.1234567890123456789::numeric) FROM generate_series(1,12001) g`);
      await db.query(`INSERT INTO ai_calls(role,task,model,ms,ok,error) VALUES('other','t','m',5,false,NULL)`);
      const before = (await db.query(`SELECT count(*)::int AS n, max(id)::text AS max, md5(string_agg(row_to_json(e)::text, '|' ORDER BY id)) AS h FROM app_events e`)).rows[0];
      const now = new Date('2026-12-10T22:00:00Z'); // 07:00 KST on the 11th
      const manifest = await b.runBackup(store, now);
      assert.equal(manifest.date, '2026-12-11');
      const events = manifest.tables.find((t) => t.name === 'app_events')!;
      assert.equal(events.rows, before.n);
      assert.equal(events.parts, 3);
      assert.ok(store.objects.has('paper/backups/2026-12-11/manifest.json'));
      assert.equal(await b.backupDue(new Date('2026-12-10T23:00:00Z')), false, 'one backup per Seoul day');
      assert.equal(await b.backupDue(new Date('2026-12-11T21:00:00Z')), false, 'not before 06:30 KST');
      assert.equal(await b.backupDue(new Date('2026-12-11T21:31:00Z')), true);
      assert.deepEqual(await b.listBackups(store), ['2026-12-11']);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM app_events WHERE kind='storage.backup_done'`)).rows[0].n, 1);

      // A later attempt that fails part-way leaves the day's complete backup as it was.
      const failing = { ...store, put: async (key: string, body: Uint8Array) => { if (key.includes('/orders/')) throw new Error('network'); await store.put(key, body); } };
      const manifestBefore = store.objects.get('paper/backups/2026-12-11/manifest.json');
      await assert.rejects(b.runBackup(failing, new Date('2026-12-10T23:30:00Z')));
      assert.equal(store.objects.get('paper/backups/2026-12-11/manifest.json'), manifestBefore);
      assert.equal((await b.storageStatus(true)).lastBackup?.label, '2026-12-11', 'last success still shown after a failure');

      // Change things, then restore.
      await db.query(`DELETE FROM app_events WHERE id % 2 = 0`);
      await db.query(`UPDATE ai_calls SET task='changed'`);
      const restored = await b.restoreBackup(store, '2026-12-11');
      assert.ok(restored.tables.length > 20);
      const after = (await db.query(`SELECT count(*)::int AS n, max(id)::text AS max, md5(string_agg(row_to_json(e)::text, '|' ORDER BY id)) AS h FROM app_events e`)).rows[0];
      assert.deepEqual(after, before);
      assert.equal((await db.query(`SELECT task FROM ai_calls`)).rows[0].task, 't');
      const next = (await db.query(`INSERT INTO app_events(kind,severity,title) VALUES('test.row','info','다음') RETURNING id::text`)).rows[0].id;
      assert.equal(BigInt(next), BigInt(before.max) + 1n, 'sequence continues after the restored max');
      await assert.rejects(b.restoreBackup(store, '2026-11-01'), /없거나/);

      // Retention: backups older than 30 days go, manifest first; others stay.
      await store.put('paper/backups/2026-11-01/manifest.json', new Uint8Array(1));
      await store.put('paper/backups/2026-11-01/orders/00000.ndjson.gz', new Uint8Array(1));
      await store.put('live/backups/2026-11-01/manifest.json', new Uint8Array(1));
      assert.equal(await b.pruneBackups(store, now), 2);
      assert.ok(store.objects.has('live/backups/2026-11-01/manifest.json'), 'other account environment untouched');
      assert.ok(store.objects.has('paper/backups/2026-12-11/manifest.json'));

      assert.equal(b.diskLevel(40), 'ok');
      assert.equal(b.diskLevel(12), 'low');
      assert.equal(b.diskLevel(3), 'critical');
      const disk = await b.checkDisk(now, dir);
      assert.ok(disk.totalBytes > 0 && disk.dbBytes > 0);
      const status = await b.storageStatus(false);
      assert.equal(status.lastBackup?.label, '2026-12-11');
      assert.equal(status.disk.dbBytes, disk.dbBytes);
    } finally {
      await db.end();
    }
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});
