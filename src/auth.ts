import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ownerPassword } from './config.ts';
const sessions = new Map<string, number>();
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export async function validPassword(input: unknown) {
  const configured = await ownerPassword();
  return (
    typeof input === 'string' &&
    configured !== null &&
    timingSafeEqual(Buffer.from(hash(input), 'hex'), Buffer.from(hash(configured), 'hex'))
  );
}
export function createSession() {
  const now = Date.now();
  for (const [key, exp] of sessions) if (exp <= now) sessions.delete(key);
  const token = randomBytes(32).toString('base64url');
  sessions.set(hash(token), now + 12 * 3600_000);
  return token;
}
export function authorized(token: string) {
  return token.length === 43 && (sessions.get(hash(token)) ?? 0) > Date.now();
}
export function revoke(token: string) {
  sessions.delete(hash(token));
}
