import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { atomic } from './db.ts';
import { ownerPassword, type Mode } from './config.ts';
import { registerDesktop, revokeDesktopHash, validPassword } from './auth.ts';

type Query = Pick<pg.PoolClient,'query'>;
type Input = Record<string, unknown>;
const hash = (text:string) => createHash('sha256').update(text).digest('hex');
const opaque = (x:unknown): x is string => typeof x==='string' && /^[a-zA-Z0-9_-]{43}$/.test(x);
const validDevice = (x:unknown): x is string => typeof x==='string' && /^[a-zA-Z0-9_-]{16,128}$/.test(x);
const accessMs=12*3600_000, rememberMs=7*86400_000;
export const validLoginId = (x:unknown): x is string =>
  typeof x==='string' && /^[가-힣a-zA-Z0-9._-]{3,32}$/u.test(x);
export const validGrantId = (x:unknown): x is string =>
  typeof x==='string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(x);

export async function desktopLoginId(store:Query):Promise<string|null> {
  const {rows:[row]}=await store.query('SELECT login_id FROM desktop_login_profile WHERE singleton');
  return row?.login_id ?? null;
}

// Provisioning only. A second run must not change an ID the owner has set.
export async function setupDesktopLoginId(store:Query, loginId:string) {
  if (!validLoginId(loginId)) throw Error('앱 아이디 형식을 확인하세요.');
  return (await store.query('UPDATE desktop_login_profile SET login_id=$1 WHERE singleton AND login_id IS NULL',[loginId])).rowCount===1;
}

// Mutations share a row lock so a sign-in cannot outlive a concurrent change
// of ID. PostgreSQL stores only one grant per device and no raw device IDs.
async function locked<T>(store:pg.Pool, fn:(c:Query,loginId:string|null)=>Promise<T>) {
  return atomic(store,async c=>{
    const {rows:[row]}=await c.query('SELECT login_id FROM desktop_login_profile WHERE singleton FOR UPDATE');
    if (!row) throw Error('앱 로그인 프로필을 확인하세요.');
    return fn(c,row.login_id);
  });
}

function forget(rows:{access_hash:string}[]) {
  for (const row of rows) revokeDesktopHash(row.access_hash);
}
export async function setDesktopLoginId(store:pg.Pool,loginId:string) {
  if (!validLoginId(loginId)) throw Error('앱 아이디 형식을 확인하세요.');
  const revoked=await locked(store,async(c,old)=>{
    if (old===loginId) return [];
    await c.query('UPDATE desktop_login_profile SET login_id=$1 WHERE singleton',[loginId]);
    return (await c.query('DELETE FROM desktop_sessions RETURNING access_hash')).rows;
  });
  forget(revoked);
}

// An intercepted database row cannot restore a session. The keyed digest also
// stops matching after a password change or against another server mode.
function proof(secret:string,mode:Mode,loginId:string,deviceHash:string,password:string) {
  return createHmac('sha256',secret).update(JSON.stringify([mode,loginId,deviceHash,password])).digest('hex');
}
function issue(mode:Mode,loginId:string,deviceHash:string,password:string,deadline:number,remember:boolean) {
  const token=randomBytes(32).toString('base64url');
  const expiresAt=Math.min(deadline,Date.now()+accessMs);
  const refreshToken=remember?randomBytes(32).toString('base64url'):null;
  return {
    result:{token,expiresAt,mode,loginId,...(refreshToken?{refreshToken,refreshExpiresAt:deadline}:{})},
    access:hash(token), refresh:refreshToken?proof(refreshToken,mode,loginId,deviceHash,password):null
  };
}
export async function openDesktopSession(store:pg.Pool,mode:Mode,input:Input) {
  const {password,loginId,deviceId}=input;
  if (typeof password!=='string' || !validLoginId(loginId) || !validDevice(deviceId) ||
      (input.mode!==undefined && input.mode!==mode) || !await validPassword(password)) return null;
  const device=hash(deviceId), remember=mode!=='live' && input.remember===true;
  const grant=await locked(store,async(c,id)=>{
    if (!id || !timingSafeEqual(Buffer.from(hash(id),'hex'),Buffer.from(hash(loginId),'hex'))) return null;
    const now=Date.now(), deadline=now+(remember?rememberMs:accessMs);
    const {result,access,refresh}=issue(mode,id,device,password,deadline,remember);
    const old=await c.query('DELETE FROM desktop_sessions WHERE expires_at<=now() OR device_hash=$1 RETURNING access_hash',[device]);
    await c.query(`INSERT INTO desktop_sessions(id,device_hash,access_hash,refresh_hash,created_at,last_used_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$5,$6)`,[randomUUID(),device,access,refresh,new Date(now),new Date(deadline)]);
    return {result,old:old.rows};
  });
  if (!grant) return null;
  forget(grant.old);
  registerDesktop(grant.result.token,grant.result.expiresAt,password);
  return grant.result;
}

export async function resumeDesktopSession(store:pg.Pool,mode:Mode,input:Input) {
  const {refreshToken,deviceId}=input;
  if (mode==='live' || !validDevice(deviceId) || !opaque(refreshToken) ||
      (input.mode!==undefined && input.mode!==mode)) return null;
  const password=await ownerPassword();
  if (!password) return null;
  const device=hash(deviceId);
  const grant=await locked(store,async(c,id)=>{
    if (!id) return null;
    const credential=proof(refreshToken,mode,id,device,password);
    const {rows:[old]}=await c.query(`SELECT access_hash,expires_at FROM desktop_sessions
      WHERE device_hash=$1 AND refresh_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE`,[device,credential]);
    if (!old || +old.expires_at<=Date.now()) return null;
    const {result,access,refresh}=issue(mode,id,device,password,+old.expires_at,true);
    await c.query(`UPDATE desktop_sessions SET access_hash=$2,prior_refresh_hash=refresh_hash,
      refresh_hash=$3,last_used_at=clock_timestamp() WHERE device_hash=$1`,[device,access,refresh]);
    return {result,old};
  });
  if (!grant) return null;
  forget([grant.old]);
  registerDesktop(grant.result.token,grant.result.expiresAt,password);
  return grant.result;
}

export async function endDesktopSession(store:pg.Pool,mode:Mode,token:string,input:Input={}) {
  const {deviceId,refreshToken}=input;
  const access=opaque(token)?hash(token):null;
  const device=validDevice(deviceId)?hash(deviceId):null;
  const password=device && opaque(refreshToken)?await ownerPassword():null;
  if (!access && !password) return;
  const removed=await locked(store,async(c,id)=>{
    const credential=password && device && id && opaque(refreshToken)
      ?proof(refreshToken,mode,id,device,password):null;
    return (await c.query(`DELETE FROM desktop_sessions WHERE access_hash=$1 OR
      (device_hash=$2 AND ($3=refresh_hash OR $3=prior_refresh_hash)) RETURNING access_hash`,
      [access,device,credential])).rows;
  });
  forget(removed);
}

export async function desktopSessions(store:Query,token:string) {
  const {rows}=await store.query(`SELECT id,created_at,last_used_at,expires_at,access_hash=$1 AS current
    FROM desktop_sessions WHERE refresh_hash IS NOT NULL AND expires_at>now() ORDER BY last_used_at DESC`,[hash(token)]);
  return rows.map(row=>({id:row.id,createdAt:+row.created_at,lastUsedAt:+row.last_used_at,
    expiresAt:+row.expires_at,current:row.current}));
}

export async function revokeDesktopSessions(store:pg.Pool,token:string,id:string|null) {
  const removed=await locked(store,async c=>(await c.query(
    'DELETE FROM desktop_sessions WHERE ($1::uuid IS NULL OR id=$1) RETURNING access_hash',[id])).rows);
  forget(removed);
  return {ok:true,revoked:removed.length,reauthenticate:removed.some(row=>row.access_hash===hash(token))};
}
