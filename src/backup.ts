// 밤마다 DB 전체를 외부 저장소(R2)로 백업하고, 30일 지난 백업은 지운다. 디스크 여유도 함께 지켜본다.
// 앱 이미지에 pg_dump가 없으므로 표마다 한 시점(REPEATABLE READ) 기준 NDJSON(행마다 row_to_json)을 gzip으로 나눠 올린다.
// 마지막에 manifest.json을 올려야 그 백업이 완성된 것으로 본다. 복원은 ops/restore-backup.mjs.
import { statfs } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { db, installSchema } from './db.ts';
import { credentials, dataDir, mode, production } from './config.ts';
import { bindScope } from './ontology.ts';
import { lockRestoredAccount, requireIsolatedTarget } from './recovery.ts';
import { registerTools, type AxTool } from './ax-registry.ts';
import { recordEvent } from './events.ts';
import { setState } from './market-data.ts';
import { ObjectStore, r2Config, StoreError } from './object-store.ts';

type Client = Pick<pg.PoolClient, 'query'>;
/** What backup, restore and archivers need from the external store (an ObjectStore, or a fake in tests). */
export type Store = Pick<ObjectStore, 'put' | 'get' | 'delete' | 'list'>;
export const backupKeepDays = 30;
const partRows = 5000;
/** Seoul calendar date of an instant. Backups are named by it. */
export const seoulDate = (at: Date) => new Date(at.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
export const backupPrefix = (date: string) => `${mode}/backups/${date}/`;

export type BackupManifest = {
  version: 2; mode: string; production: boolean; scope: string; schema: string; lastObservation: string;
  date: string; createdAt: string; finishedAt: string; attempt: string;
  tables: { name: string; rows: number; parts: number; bytes: number; sha256: string[] }[];
};
const excluded = new Set(['storage_runs','browser_sessions','desktop_sessions','mcp_clients','live_approvals','recovery_guard','recovery_retired_candidates']);
const hash = (data: Uint8Array|string) => createHash('sha256').update(data).digest('hex');
const lastObservation = async (c: Client): Promise<string> =>
  (await c.query('SELECT coalesce(max(sequence),0)::text AS seq FROM report_order_states')).rows[0].seq;
async function schemaHash(c: Client) {
  const columns = await c.query(`SELECT t.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated
    FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_attribute a ON a.attrelid=t.oid
    WHERE n.nspname=current_schema() AND t.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY t.relname COLLATE "C",a.attname COLLATE "C"`);
  return hash(JSON.stringify(columns.rows));
}

async function startRun(kind: string, label: string) {
  return (await db.query('INSERT INTO storage_runs(kind,label) VALUES($1,$2) RETURNING id', [kind, label])).rows[0].id as string;
}
async function finishRun(id: string, r: { ok: boolean; objects?: number; bytes?: number; rows?: number; message?: string }) {
  await db.query('UPDATE storage_runs SET finished_at=now(),ok=$2,objects=$3,bytes=$4,rows=$5,message=$6 WHERE id=$1',
    [id, r.ok, r.objects ?? 0, r.bytes ?? 0, r.rows ?? 0, r.message?.slice(0, 500) ?? null]);
}

/** Every table of the app's schema, in a stable order. */
export async function appTables(c: Client = db): Promise<string[]> {
  return (await c.query(`SELECT table_name FROM information_schema.tables
    WHERE table_schema=current_schema() AND table_type='BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.table_name);
}
const ident = (name: string) => '"' + name.replaceAll('"', '""') + '"';

/**
 * Writes one consistent backup without sessions or reusable credentials. Each table is cut into gzip parts of
 * 5,000 rows; manifest.json goes last. A second run the same day overwrites the same keys.
 */
export async function runBackup(store: Store, fixedTime?: Date, pool: pg.Pool = db): Promise<BackupManifest> {
  const now=fixedTime??new Date();
  // Each attempt writes its parts under its own folder; the date's manifest.json is replaced only after every part
  // is stored, so a retry never mixes with (or breaks) the last complete backup of the day.
  const date = seoulDate(now), attempt = 'a' + Date.now().toString(36) + randomBytes(3).toString('hex');
  const prefix = backupPrefix(date) + attempt + '/';
  const run = await startRun('backup', date);
  let objects = 0, bytes = 0, rows = 0;
  const c = await pool.connect();
  try {
    await bindScope(c,true);
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // The storage worker may have spent minutes archiving before this transaction began.
    const snapshot:Date=fixedTime??(await c.query('SELECT clock_timestamp() AS captured')).rows[0].captured;
    if(seoulDate(snapshot)!==date)throw Error('백업 중 기준일 변경 · 다음 주기에 재확인');
    const manifest: BackupManifest = { version:2, mode, production, date, createdAt:snapshot.toISOString(), finishedAt:'', attempt, tables:[],
      scope:await bindScope(c), schema:await schemaHash(c), lastObservation:await lastObservation(c) };
    for (const name of await appTables(c)) {
      if (excluded.has(name)) continue;
      await c.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS j FROM ${ident(name)} t`);
      const entry = { name, rows: 0, parts: 0, bytes: 0, sha256:[] as string[] };
      for (;;) {
        const chunk = (await c.query(`FETCH ${partRows} FROM backup_rows`)).rows;
        if (!chunk.length && entry.parts > 0) break;
        const gz = gzipSync(chunk.map((r) => r.j).join('\n') + (chunk.length ? '\n' : ''));
        await store.put(`${prefix}${name}/${String(entry.parts).padStart(5, '0')}.ndjson.gz`, gz, 'application/gzip');
        entry.sha256.push(hash(gz));
        entry.parts++; entry.rows += chunk.length; entry.bytes += gz.length;
        if (chunk.length < partRows) break;
      }
      await c.query('CLOSE backup_rows');
      manifest.tables.push(entry);
      objects += entry.parts; bytes += entry.bytes; rows += entry.rows;
    }
    await c.query('COMMIT');
    manifest.finishedAt = new Date().toISOString();
    const body = new TextEncoder().encode(JSON.stringify(manifest, null, 1));
    await store.put(backupPrefix(date) + 'manifest.json', body, 'application/json');
    objects++; bytes += body.length;
    await finishRun(run, { ok: true, objects, bytes, rows });
    await recordEvent({ kind: 'storage.backup_done', title: `DB 백업 완료 (${date})`, severity: 'info',
      body: `${manifest.tables.length}개 표, ${rows.toLocaleString('ko-KR')}행, ${(bytes / 1048576).toFixed(1)}MB를 외부 저장소에 올렸습니다.`,
      data: { date, tables: manifest.tables.length, rows, bytes }, dedupe: 'backup:' + date });
    return manifest;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    const message = e instanceof StoreError ? e.message : '백업 중 오류: ' + (e instanceof Error ? e.message : String(e));
    await finishRun(run, { ok: false, objects, bytes, rows, message });
    await recordEvent({ kind: 'storage.backup_failed', title: `DB 백업 실패 (${date})`, severity: 'warning', body: message,
      data: { date }, dedupe: 'backup-failed:' + date });
    throw e;
  } finally {
    c.release();
  }
}

/** Deletes backups whose date is more than keepDays before today (Seoul). Only dated folders under this mode's prefix. */
export async function pruneBackups(store: Store, now = new Date(), keepDays = backupKeepDays) {
  const cutoff = seoulDate(new Date(now.getTime() - keepDays * 86400_000));
  const old = (await store.list(`${mode}/backups/`)).filter((o) => {
    const day = /^[a-z]+\/backups\/(\d{4}-\d{2}-\d{2})\//.exec(o.key)?.[1];
    return day !== undefined && day < cutoff;
  });
  // Manifest first, so a half-deleted backup never looks complete.
  old.sort((a, b) => Number(b.key.endsWith('manifest.json')) - Number(a.key.endsWith('manifest.json')));
  for (const o of old) await store.delete(o.key);
  if (old.length) {
    const run = await startRun('prune', cutoff);
    await finishRun(run, { ok: true, objects: old.length, bytes: old.reduce((s, o) => s + o.size, 0) });
  }
  return old.length;
}

/** Backup is due once per Seoul date, from 06:30 KST (after the US close, before Korean pre-open work). */
export async function backupDue(now: Date) {
  const kst = new Date(now.getTime() + 9 * 3600_000);
  if (kst.getUTCHours() * 60 + kst.getUTCMinutes() < 6 * 60 + 30) return false;
  const last = (await db.query(`SELECT label,ok,started_at FROM storage_runs WHERE kind='backup' ORDER BY started_at DESC LIMIT 1`)).rows[0];
  if (!last) return true;
  if (last.ok && last.label === seoulDate(now)) return false;
  // A failed or unfinished attempt waits 30 minutes before the next try.
  if (last.ok !== true && now.getTime() - new Date(last.started_at).getTime() < 30 * 60_000) return false;
  return true;
}

export type DiskState = { at: string; freeBytes: number; totalBytes: number; freePct: number; dbBytes: number; level: 'ok' | 'low' | 'critical' };
export function diskLevel(freePct: number): DiskState['level'] {
  return freePct < 5 ? 'critical' : freePct < 15 ? 'low' : 'ok';
}
/** Free space of the disk holding the app's data folder (the home PC drive) and the database size. Alerts when low. */
export async function checkDisk(now = new Date(), dir = dataDir): Promise<DiskState> {
  const fs = await statfs(dir);
  const totalBytes = fs.blocks * fs.bsize, freeBytes = fs.bavail * fs.bsize;
  const dbBytes = Number((await db.query('SELECT pg_database_size(current_database()) AS n')).rows[0].n);
  const freePct = totalBytes ? Math.round((freeBytes / totalBytes) * 1000) / 10 : 100;
  const state: DiskState = { at: now.toISOString(), freeBytes, totalBytes, freePct, dbBytes, level: diskLevel(freePct) };
  await setState('storage', state);
  if (state.level !== 'ok') {
    const gb = (n: number) => (n / 1073741824).toFixed(1) + 'GB';
    await recordEvent({ kind: 'storage.low', severity: state.level === 'critical' ? 'critical' : 'warning',
      title: `디스크 여유 ${state.freePct}% (${gb(freeBytes)} 남음)`,
      body: `앱 데이터가 있는 디스크의 여유가 ${state.level === 'critical' ? '5' : '15'}% 아래입니다. DB ${gb(dbBytes)}. 오래된 파일을 정리하거나 외부 저장소 백업을 확인하세요.`,
      data: state, dedupe: `storage-low:${state.level}:${seoulDate(now)}` });
  }
  return state;
}

/** Owner view: disk, DB size, last backups, whether R2 is registered. */
export async function storageStatus(registered: boolean) {
  const disk = (await db.query(`SELECT value FROM worker_state WHERE key='storage'`)).rows[0]?.value ?? null;
  const runs = (await db.query(`SELECT kind,label,started_at AS "startedAt",finished_at AS "finishedAt",ok,objects,bytes::float8,rows::float8,message
    FROM storage_runs ORDER BY started_at DESC LIMIT 10`)).rows;
  const lastBackup = (await db.query(`SELECT kind,label,started_at AS "startedAt",finished_at AS "finishedAt",ok,objects,bytes::float8,rows::float8,message
    FROM storage_runs WHERE kind='backup' AND ok ORDER BY started_at DESC LIMIT 1`)).rows[0] ?? null;
  return { registered, keepDays: backupKeepDays, disk, lastBackup, runs };
}

const next = new Map<string, number>();
async function every(name: string, ms: number, work: () => Promise<unknown>) {
  if ((next.get(name) ?? 0) > Date.now()) return;
  next.set(name, Date.now() + ms);
  try { await work(); } catch { next.set(name, Date.now() + Math.min(ms, 10 * 60_000)); }
}
/** Hooks that later steps add (e.g. moving old AI call bodies to the store). Each runs at most hourly. */
const archivers: { name: string; run: (store: Store | null, now: Date) => Promise<unknown> }[] = [];
/** run gets null when R2 is not registered: it may then only trim locally. */
export function registerArchiver(name: string, run: (store: Store | null, now: Date) => Promise<unknown>) {
  if (!archivers.some((a) => a.name === name)) archivers.push({ name, run });
}
/** One worker turn of storage care: disk check every 10 minutes, hourly archivers; with R2 registered, the daily backup and pruning. */
export async function storageTick(store: Store | null, now = new Date()) {
  await every('disk', 10 * 60_000, () => checkDisk(now));
  for (const a of archivers) await every('archive-' + a.name, 3600_000, () => a.run(store, now));
  if (!store) return;
  if (await backupDue(now)) {
    try {
      await runBackup(store);
      await pruneBackups(store, now);
    } catch { /* recorded in storage_runs and app_events */ }
  }
}

const storageTool: AxTool<Record<string, never>> = {
  name: 'storage_status',
  description: '집 서버 저장 공간 상태: 앱 데이터 디스크 여유(%), DB 크기, 외부 저장소(R2) 등록 여부, 최근 백업·정리 기록. "백업 됐어?", "용량 괜찮아?"에 씁니다.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => storageStatus(r2Config((await credentials()).r2) !== null),
};
registerTools(storageTool);

/** Complete backups (manifest present), newest first. */
export async function listBackups(store: Store) {
  return (await store.list(`${mode}/backups/`)).filter((o) => o.key.endsWith('/manifest.json'))
    .map((o) => o.key.split('/')[2]).sort().reverse();
}
export async function readManifest(store: Store, date: string): Promise<BackupManifest | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('날짜는 YYYY-MM-DD 형식이어야 합니다.');
  const raw = await store.get(backupPrefix(date) + 'manifest.json');
  return raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
}

// Preserve the database's FK checks. Replay parent tables first and suppress only
// application triggers (events and order observations are already in the backup).
async function loadOrder(c: Client, manifest: BackupManifest) {
  const dependencies = (await c.query<{child:string; parent:string}>(`SELECT t.relname AS child,p.relname AS parent
    FROM pg_constraint f JOIN pg_class t ON t.oid=f.conrelid JOIN pg_class p ON p.oid=f.confrelid
    JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=current_schema() AND f.contype='f'`)).rows;
  const remaining = new Map(manifest.tables.map(t=>[t.name,t]));
  const ordered: BackupManifest['tables'] = [];
  while (remaining.size) {
    const next = [...remaining.values()].find(t=>!dependencies.some(f=>f.child===t.name && remaining.has(f.parent)));
    if (!next) throw Error('복원 순서를 결정할 수 없는 외래 키가 있습니다.');
    ordered.push(next);
    remaining.delete(next.name);
  }
  return ordered;
}

/** Only a fresh recovery database can be initialized, loaded and locked. The source is never truncated. */
export async function restoreBackup(store: Store, date: string, pool: pg.Pool = db) {
  const manifest = await readManifest(store, date);
  if (!manifest) throw new Error(date + ' 백업이 없거나 완성되지 않았습니다.');
  if (manifest.version !== 2) throw Error('구형 백업은 계좌 결속과 조각 지문이 없어 조회만 가능합니다.');
  if (manifest.mode !== mode || manifest.production !== production) throw Error('백업 계좌 환경이 다릅니다.');
  if (manifest.date !== date || !/^a[a-z0-9]+$/.test(manifest.attempt) ||
      !Number.isFinite(Date.parse(manifest.createdAt)) || seoulDate(new Date(manifest.createdAt)) !== date ||
      !Number.isFinite(Date.parse(manifest.finishedAt)) || !Array.isArray(manifest.tables))
    throw Error('백업 판본이나 시각이 잘못되었습니다.');
  const c = await pool.connect();
  const restored: { name: string; rows: number }[] = [];
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(4172501)');
    await requireIsolatedTarget(c);
    if ((await appTables(c)).length) throw Error('비어 있는 격리 DB만 복원할 수 있습니다.');
    await installSchema(c);
    const present = await appTables(c);
    if (manifest.schema !== await schemaHash(c) ||
        JSON.stringify(manifest.tables.map(t=>t.name).sort()) !== JSON.stringify(present.filter(t=>!excluded.has(t)).sort()))
      throw Error('백업의 표 또는 스키마가 다릅니다. 백업을 만든 버전을 사용하세요.');
    // Newly initialized tables include default configuration rows.
    await c.query('TRUNCATE ' + present.map(ident).join(','));
    const triggers = (await c.query(`SELECT DISTINCT t.relname FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_trigger g ON g.tgrelid=t.oid WHERE n.nspname=current_schema() AND NOT g.tgisinternal`)).rows;
    for (const t of triggers) await c.query('ALTER TABLE '+ident(t.relname)+' DISABLE TRIGGER USER');
    for (const t of await loadOrder(c, manifest)) {
      if (!Number.isSafeInteger(t.rows) || t.rows<0 || t.parts!==Math.max(1,Math.ceil(t.rows/partRows)) ||
          !Array.isArray(t.sha256) || t.sha256.length!==t.parts) throw Error('백업 조각 목록이 맞지 않습니다.');
      const cols = (await c.query(`SELECT attname FROM pg_attribute
        WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='' ORDER BY attnum`,
        [ident(t.name)])).rows.map(r=>ident(r.attname)).join(',');
      let rows = 0, bytes = 0;
      for (let part = 0; part < t.parts; part++) {
        const raw = await store.get(`${backupPrefix(date)}${manifest.attempt}/${t.name}/${String(part).padStart(5, '0')}.ndjson.gz`);
        if (!raw) throw new Error(`${t.name} ${part}번 조각이 없습니다.`);
        if (hash(raw)!==t.sha256[part]) throw Error(`${t.name} ${part}번 조각의 지문이 다릅니다.`);
        bytes += raw.length;
        const lines = gunzipSync(raw).toString('utf8').split('\n').filter(Boolean);
        if (!lines.length) continue;
        for (let i = 0; i < lines.length; i += 500) {
          await c.query(`INSERT INTO ${ident(t.name)}(${cols}) OVERRIDING SYSTEM VALUE SELECT ${cols} FROM json_populate_recordset(NULL::${ident(t.name)}, $1::json)`,
            ['[' + lines.slice(i, i + 500).join(',') + ']']);
        }
        rows += lines.length;
      }
      if (rows !== t.rows || bytes!==t.bytes) throw Error(`${t.name} 행 수 또는 크기가 맞지 않습니다.`);
      restored.push({ name: t.name, rows });
    }
    if (manifest.scope!==await bindScope(c) || manifest.lastObservation!==await lastObservation(c))
      throw Error('백업 계좌 또는 주문 관측 순번이 일치하지 않습니다.');
    // Serial and identity columns continue after the restored maximum.
    const seqs = (await c.query(`SELECT c.relname AS t, a.attname AS col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS seq
      FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=current_schema() AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
        AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL`)).rows;
    // ALTER SEQUENCE ... RESTART is transactional (setval is not), so a failed restore leaves sequences as they were.
    for (const s of seqs) {
      const next = BigInt((await c.query(`SELECT coalesce(max(${ident(s.col)}), 0)::text AS m FROM ${ident(s.t)}`)).rows[0].m) + 1n;
      await c.query(`ALTER SEQUENCE ${s.seq} RESTART WITH ${next}`);
    }
    const generation = await lockRestoredAccount(c,manifest.scope,manifest.createdAt);
    for (const t of triggers) await c.query('ALTER TABLE '+ident(t.relname)+' ENABLE TRIGGER USER');
    await c.query('COMMIT');
    return { date, tables: restored, generation };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
