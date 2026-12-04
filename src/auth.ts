import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ownerPassword, dataDir } from './config.ts';
type SessionKind = 'owner' | 'demo';
const sessions = new Map<string, { expiresAt: number; kind: SessionKind }>();
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export async function validPassword(input: unknown) {
  const configured = await ownerPassword();
  return (
    typeof input === 'string' &&
    configured !== null &&
    timingSafeEqual(Buffer.from(hash(input), 'hex'), Buffer.from(hash(configured), 'hex'))
  );
}
export function createSession(kind: SessionKind) {
  const now = Date.now();
  for (const [key, session] of sessions) if (session.expiresAt <= now) sessions.delete(key);
  const token = randomBytes(32).toString('base64url');
  sessions.set(hash(token), { expiresAt: now + 12 * 3600_000, kind });
  return token;
}
export function authorized(token: string, required?: SessionKind) {
  if (token.length !== 43) return false;
  const session = sessions.get(hash(token));
  return !!session && session.expiresAt > Date.now() && (!required || required === session.kind);
}
export function revoke(token: string) {
  sessions.delete(hash(token));
}

export async function authorizedReportReader(header: string | undefined) {
  const value = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '')?.[1];
  if (!value) return false;
  try {
    const file = process.env.LAB_REPORT_TOKEN_FILE || join(dataDir, 'lab-report-token');
    const expected = (await readFile(file, 'utf8')).trim();
    return /^[a-f0-9]{64}$/.test(expected) && timingSafeEqual(Buffer.from(expected), Buffer.from(value));
  } catch { return false; }
}
