import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ownerPassword, dataDir } from './config.ts';
type SessionKind = 'owner' | 'demo';
const sessions = new Map<string, { expiresAt: number; kind: SessionKind; desktopProof?: string }>();
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export async function validPassword(input: unknown) {
  const configured = await ownerPassword();
  return (
    typeof input === 'string' &&
    configured !== null &&
    timingSafeEqual(Buffer.from(hash(input), 'hex'), Buffer.from(hash(configured), 'hex'))
  );
}
function register(kind: SessionKind, token:string, expiresAt:number, desktopProof?: string) {
  const now = Date.now();
  for (const [key, session] of sessions) if (session.expiresAt <= now) sessions.delete(key);
  sessions.set(hash(token), { expiresAt, kind, desktopProof });
  return token;
}
export function createSession(kind: SessionKind) {
  return register(kind,randomBytes(32).toString('base64url'),Date.now()+12*3600_000);
}

const desktopProof = (token:string, password:string) =>
  createHmac('sha256',token).update(password).digest('hex');
export function registerDesktop(token:string, expiresAt:number, password:string) {
  register('owner',token,expiresAt,desktopProof(token,password));
}
export function revokeDesktopHash(key:string) {
  if (sessions.get(key)?.desktopProof) sessions.delete(key);
}
// Re-check the shared grant on entry, even if revocation happened in another
// process. The normal browser and legacy paths still only need a map lookup.
export async function activeSession(store: Store, token:string) {
  if (!authorized(token)) return false;
  const key=hash(token), proof=sessions.get(key)?.desktopProof;
  if (!proof) return true;
  const password=await ownerPassword();
  if (!password || proof!==desktopProof(token,password) ||
      !(await store.query('SELECT 1 FROM desktop_sessions WHERE access_hash=$1 AND expires_at>now()',[key])).rowCount) {
    revokeDesktopHash(key);
    return false;
  }
  return authorized(token);
}

// A cookie can cross ports on the same host. Require a separate origin-bound browser
// value too. Neither alone is a login, and neither is the API bearer token.
const opaque = /^[A-Za-z0-9_-]{43}$/;
export function browserOrigin(req:IncomingMessage) {
  try {
    const url=new URL(req.headers.origin ?? '');
    if (url.host !== req.headers.host || url.origin !== req.headers.origin) return null;
    const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
    if (url.protocol!=='https:' && !(local && url.protocol==='http:')) return null;
    return url.origin;
  } catch { return null; }
}
const cookieName = (origin:string) => 'kis_restore_'+hash(origin).slice(0,16);
function browserCookie(origin:string, value:string, seconds?:number) {
  return cookieName(origin)+'='+value+'; Path=/api/browser-session; HttpOnly; SameSite=Strict'+
    (origin.startsWith('https:')?'; Secure':'')+(seconds===undefined?'':'; Max-Age='+seconds);
}
function browserToken(origin:string, secret:string, device:string, password:string) {
  return createHmac('sha256',secret).update(JSON.stringify([origin,device,password])).digest('base64url');
}
type Store = Pick<pg.Pool,'query'>;
export async function openBrowserSession(store:Store, origin:string, res:ServerResponse, password:string, remember:boolean) {
  const secret=randomBytes(32).toString('base64url'), device=randomBytes(32).toString('base64url');
  const token=browserToken(origin,secret,device,password);
  const seconds=remember?7*86400:12*3600;
  const expiresAt=Date.now()+seconds*1000;
  await store.query('DELETE FROM browser_sessions WHERE expires_at<=now()');
  await store.query('INSERT INTO browser_sessions(session_hash,expires_at) VALUES($1,$2)',[hash(token),new Date(expiresAt)]);
  res.setHeader('Set-Cookie',browserCookie(origin,secret,remember?seconds:undefined));
  return {token:register('owner',token,expiresAt),device,expiresAt};
}
export async function resumeBrowserSession(store:Store, req:IncomingMessage, device:unknown) {
  const origin=browserOrigin(req);
  if (!origin || typeof device!=='string' || !opaque.test(device)) return null;
  const prefix=cookieName(origin)+'=';
  const secret=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(prefix))?.slice(prefix.length);
  if (!secret || !opaque.test(secret)) return null;
  const password=await ownerPassword();
  if (!password) return null;
  const token=browserToken(origin,secret,device,password);
  // Restore the original fixed deadline. Reloading the page never extends the login.
  const {rows:[row]}=await store.query('SELECT expires_at FROM browser_sessions WHERE session_hash=$1 AND expires_at>now()',[hash(token)]);
  if (!row || +row.expires_at<=Date.now()) return null;
  return {token:register('owner',token,+row.expires_at),expiresAt:+row.expires_at};
}
export async function endBrowserSession(store:Store,req:IncomingMessage,res:ServerResponse,token:string) {
  const origin=browserOrigin(req);
  if (!origin || !opaque.test(token)) return;
  res.setHeader('Set-Cookie',browserCookie(origin,'',0));
  await store.query('DELETE FROM browser_sessions WHERE session_hash=$1',[hash(token)]);
  revoke(token);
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
