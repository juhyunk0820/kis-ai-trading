// 밤마다 DB 전체를 외부 저장소(R2)로 백업하고, 30일 지난 백업은 지운다. 디스크 여유도 함께 지켜본다.
// 앱 이미지에 pg_dump가 없으므로 표마다 한 시점(REPEATABLE READ) 기준 NDJSON(행마다 row_to_json)을 gzip으로 나눠 올린다.
// 마지막에 manifest.json을 올려야 그 백업이 완성된 것으로 본다. 복원은 ops/restore-backup.mjs.
import { statfs } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { db } from './db.ts';
import { credentials, dataDir, mode } from './config.ts';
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
  version: 1; mode: string; date: string; createdAt: string; finishedAt: string;
  /** Folder of this attempt's parts under the date (absent in the first format: parts directly under the date). */
  attempt?: string;
  tables: { name: string; rows: number; parts: number; bytes: number }[];
};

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
 * Writes one consistent backup of every table under <mode>/backups/<Seoul date>/. Each table is cut into gzip parts of
 * 5,000 rows; manifest.json goes last. A second run the same day overwrites the same keys.
 */
export async function runBackup(store: Store, now = new Date(), pool: pg.Pool = db): Promise<BackupManifest> {
  // Each attempt writes its parts under its own folder; the date's manifest.json is replaced only after every part
  // is stored, so a retry never mixes with (or breaks) the last complete backup of the day.
  const date = seoulDate(now), attempt = 'a' + Date.now().toString(36) + randomBytes(3).toString('hex');
  const prefix = backupPrefix(date) + attempt + '/';
  const run = await startRun('backup', date);
  const manifest: BackupManifest = { version: 1, mode, date, createdAt: now.toISOString(), finishedAt: '', attempt, tables: [] };
  let objects = 0, bytes = 0, rows = 0;
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for (const name of await appTables(c)) {
      if (name === 'browser_sessions') continue;
      await c.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS j FROM ${ident(name)} t`);
      const entry = { name, rows: 0, parts: 0, bytes: 0 };
      for (;;) {
        const chunk = (await c.query(`FETCH ${partRows} FROM backup_rows`)).rows;
        if (!chunk.length && entry.parts > 0) break;
        const gz = gzipSync(chunk.map((r) => r.j).join('\n') + (chunk.length ? '\n' : ''));
        await store.put(`${prefix}${name}/${String(entry.parts).padStart(5, '0')}.ndjson.gz`, gz, 'application/gzip');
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
      await runBackup(store, now);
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

/**
 * Replaces every table in the manifest with the backup's rows, in one transaction (all or nothing). Run it with the app
 * stopped (ops/restore-backup.mjs). Triggers and foreign keys are off during the load; columns are matched by name, so a
 * backup from an older schema loads into a newer one (new columns take their defaults). Sequences restart after the max.
 */
export async function restoreBackup(store: Store, date: string, pool: pg.Pool = db) {
  const manifest = await readManifest(store, date);
  if (!manifest) throw new Error(date + ' 백업이 없거나 완성되지 않았습니다.');
  if (manifest.mode !== mode) throw new Error(`백업 계좌 환경(${manifest.mode})과 지금 환경(${mode})이 다릅니다.`);
  const c = await pool.connect();
  const restored: { name: string; rows: number }[] = [];
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    const present = new Set(await appTables(c));
    // storage_runs stays as it is here: it records this server's own backup history, including the backup being restored.
    if (present.has('browser_sessions')) await c.query('TRUNCATE browser_sessions');
    const tables = manifest.tables.filter((t) => present.has(t.name) && !['storage_runs','browser_sessions'].includes(t.name));
    if (tables.length) await c.query('TRUNCATE ' + tables.map((t) => ident(t.name)).join(','));
    for (const t of tables) {
      const columns = new Set((await c.query(`SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attgenerated=''`,
        [ident(t.name)])).rows.map((r) => r.attname as string));
      let rows = 0;
      for (let part = 0; part < t.parts; part++) {
        const raw = await store.get(`${backupPrefix(date)}${manifest.attempt ? manifest.attempt + '/' : ''}${t.name}/${String(part).padStart(5, '0')}.ndjson.gz`);
        if (!raw) throw new Error(`${t.name} ${part}번 조각이 없습니다.`);
        const lines = gunzipSync(raw).toString('utf8').split('\n').filter(Boolean);
        if (!lines.length) continue;
        const cols = Object.keys(JSON.parse(lines[0])).filter((k) => columns.has(k)).map(ident).join(',');
        for (let i = 0; i < lines.length; i += 500) {
          await c.query(`INSERT INTO ${ident(t.name)}(${cols}) OVERRIDING SYSTEM VALUE SELECT ${cols} FROM json_populate_recordset(NULL::${ident(t.name)}, $1::json)`,
            ['[' + lines.slice(i, i + 500).join(',') + ']']);
        }
        rows += lines.length;
      }
      if (rows !== t.rows) throw new Error(`${t.name} 행 수가 맞지 않습니다 (${rows}/${t.rows}).`);
      restored.push({ name: t.name, rows });
    }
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
    await c.query('COMMIT');
    return { date, tables: restored, skipped: manifest.tables.filter((t) => !present.has(t.name)).map((t) => t.name) };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
