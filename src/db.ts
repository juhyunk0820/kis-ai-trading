import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { mode } from './config.ts';
import { bindScope } from './ontology.ts';

const password = process.env.DB_PASSWORD_FILE
  ? (await readFile(process.env.DB_PASSWORD_FILE, 'utf8')).trim()
  : undefined;
export const db = new pg.Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL, max: 8 }
    : {
        host: process.env.DB_HOST ?? '127.0.0.1',
        port: Number(process.env.DB_PORT ?? 5432),
        database: process.env.DB_NAME ?? 'trading',
        user: process.env.DB_USER ?? 'trading',
        password,
        max: 8,
      },
);
db.on('error', () => console.error('데이터베이스 연결이 끊겼습니다.'));
export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>) {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
/**
 * Runs fn as one unit on whatever the caller holds: a pool gets its own transaction, a client already inside a
 * transaction gets a savepoint (so a failure undoes only this unit), and a bare client gets BEGIN/COMMIT.
 */
let savepoints = 0;
export async function atomic<T>(c: Pick<pg.PoolClient, 'query'>, fn: (c: Pick<pg.PoolClient, 'query'>) => Promise<T>): Promise<T> {
  if (c instanceof pg.Pool) {
    const client = await c.connect();
    try { return await atomic(client, fn); } finally { client.release(); }
  }
  const name = 'unit_' + ++savepoints;
  let nested = true;
  try { await c.query('SAVEPOINT ' + name); }
  catch (e) { if ((e as { code?: string }).code !== '25P01') throw e; nested = false; await c.query('BEGIN'); }
  try {
    const result = await fn(c);
    await c.query(nested ? 'RELEASE SAVEPOINT ' + name : 'COMMIT');
    return result;
  } catch (e) {
    await c.query(nested ? 'ROLLBACK TO SAVEPOINT ' + name : 'ROLLBACK').catch(() => {});
    throw e;
  }
}
export async function initDb() {
  await transaction(async (c) => {
    await installSchema(c);
    const guard = (await c.query('SELECT source_scope,released_at FROM recovery_guard')).rows[0];
    if (guard) {
      if (!guard.released_at) throw Error('복구 대사와 오너 확인 전에는 앱을 기동할 수 없습니다.');
      if (mode!=='paper' || await bindScope(c)!==guard.source_scope) throw Error('복구 계좌를 다시 확인하세요.');
    }
  });
}
// The recovery CLI initializes a clean database inside the same transaction as the restore.
export async function installSchema(c:pg.PoolClient) {
    await c.query('SELECT pg_advisory_xact_lock(4172501)');
    await c.query(
      'CREATE TABLE IF NOT EXISTS account_environment (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), mode text NOT NULL)',
    );
    await c.query('INSERT INTO account_environment(mode) VALUES($1) ON CONFLICT DO NOTHING', [mode]);
    if ((await c.query('SELECT mode FROM account_environment')).rows[0].mode !== mode)
      throw new Error('Database and account mode differ');
    for (const name of ['schema.sql', 'external-schema.sql', 'market-schema.sql', 'daily-report-schema.sql', 'strategy-schema.sql', 'archive-schema.sql', 'sbh-news-schema.sql',
      'chat-thread-schema.sql', 'chat-action-schema.sql', 'chart-schema.sql', 'instrument-schema.sql', 'backtest-schema.sql', 'signal-schema.sql', 'guru-schema.sql', 'financial-schema.sql', 'scorecard-schema.sql', 'review-schema.sql', 'mandate-schema.sql', 'event-schema.sql', 'history-schema.sql', 'market-signal-schema.sql', 'ai-roles-schema.sql', 'report-plan-schema.sql', 'recommend-schema.sql', 'adoption-schema.sql', 'market-temperature-schema.sql', 'watchlist-schema.sql', 'storage-schema.sql', 'trace-schema.sql', 'mcp-schema.sql', 'kb-schema.sql', 'evaluation-schema.sql', 'quality-schema.sql','quality-grants.sql','quality-budget.sql','quality-assignment.sql','quality-jobs.sql'])
      await c.query(await readFile(new URL(name, import.meta.url), 'utf8'));
    for (const name of ['ontology-schema.sql','nav-schema.sql','ontology-identity.sql','ontology-editions.sql','ontology-screen.sql','ontology-plan.sql','ontology-checks.sql','graph-store.sql','shadow.sql','comparison.sql'])
      await c.query(await readFile(new URL(name, import.meta.url), 'utf8'));
    for (const name of ['desktop-auth-schema.sql','kis-accounting-schema.sql'])
      await c.query(await readFile(new URL(name, import.meta.url), 'utf8'));
}
