import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { mode } from './config.ts';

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
export async function initDb() {
  await transaction(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(4172501)');
    await c.query(
      'CREATE TABLE IF NOT EXISTS account_environment (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), mode text NOT NULL)',
    );
    await c.query('INSERT INTO account_environment(mode) VALUES($1) ON CONFLICT DO NOTHING', [mode]);
    if ((await c.query('SELECT mode FROM account_environment')).rows[0].mode !== mode)
      throw new Error('Database and account mode differ');
    for (const name of ['schema.sql', 'external-schema.sql', 'market-schema.sql', 'daily-report-schema.sql', 'strategy-schema.sql', 'archive-schema.sql', 'sbh-news-schema.sql',
      'chat-thread-schema.sql', 'chat-action-schema.sql', 'chart-schema.sql', 'instrument-schema.sql', 'backtest-schema.sql', 'signal-schema.sql', 'guru-schema.sql', 'financial-schema.sql', 'scorecard-schema.sql', 'review-schema.sql', 'mandate-schema.sql', 'event-schema.sql', 'history-schema.sql', 'market-signal-schema.sql', 'ai-roles-schema.sql', 'report-plan-schema.sql', 'recommend-schema.sql', 'adoption-schema.sql', 'market-temperature-schema.sql', 'watchlist-schema.sql'])
      await c.query(await readFile(new URL(name, import.meta.url), 'utf8'));
  });
}
