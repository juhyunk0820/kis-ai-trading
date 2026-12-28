import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { activeSession, authorized, createSession, registerDesktop, revoke } from '../src/auth.ts';
import { desktopLoginId, desktopSessions, endDesktopSession, openDesktopSession, resumeDesktopSession,
  revokeDesktopSessions, setDesktopLoginId, setupDesktopLoginId, validGrantId, validLoginId } from '../src/desktop-auth.ts';

const password='fixture-password-only', loginId='테스트.Test-12_';
const deviceId=randomUUID(), credentials={loginId,password,deviceId,remember:true};
async function fixture(t:TestContext) {
  const file=join(tmpdir(),'kis-desktop-login-'+randomUUID());
  const old=process.env.OWNER_PASSWORD_FILE;
  await writeFile(file,password,{flag:'wx'});
  process.env.OWNER_PASSWORD_FILE=file;
  t.after(async()=>{
    if (old===undefined) delete process.env.OWNER_PASSWORD_FILE;
    else process.env.OWNER_PASSWORD_FILE=old;
    await unlink(file);
  });
  return file;
}

test('desktop login ID, grant and mode checks reject malformed or crossed credentials before DB access',async t=>{
  await fixture(t);
  const unreachable={} as pg.Pool;
  assert(validLoginId(loginId));
  for (const s of ['ab','test user','x'.repeat(33),'abc/abc',undefined,false,'abc\n']) assert(!validLoginId(s));
  assert(validGrantId(randomUUID()));
  assert(!validGrantId('bad-id'));
  for (const invalid of [{deviceId:'bad'}, {mode:'fixture'}, {loginId:undefined}, {password:'wrong'}])
    assert.equal(await openDesktopSession(unreachable,'paper',{...credentials,...invalid}),null);
  const refresh={refreshToken:randomBytes(32).toString('base64url'),deviceId};
  assert.equal(await resumeDesktopSession(unreachable,'live',refresh),null);
  assert.equal(await resumeDesktopSession(unreachable,'paper',{...refresh,mode:'live'}),null);
  assert.equal(await resumeDesktopSession(unreachable,'paper',{deviceId}),null);
  assert.equal(await resumeDesktopSession(unreachable,'paper',{...refresh,deviceId:'bad'}),null);
});

test('desktop access requires a current grant and current owner password while legacy sessions remain compatible',async t=>{
  const file=await fixture(t);
  const token=randomBytes(32).toString('base64url');
  let found=true;
  const store={query:async()=>({rowCount:found?1:0})} as unknown as pg.Pool;
  const legacy=createSession('owner');
  t.after(()=>{revoke(legacy);revoke(token);});
  registerDesktop(token,Date.now()+60_000,password);
  assert(await activeSession(store,token));
  found=false;
  assert(!await activeSession(store,token));
  assert(!authorized(token));
  found=true;
  registerDesktop(token,Date.now()+60_000,password);
  await writeFile(file,'new-fixture-password');
  assert(!await activeSession(store,token));
  assert(!authorized(token));
  assert(await activeSession(store,legacy));
  registerDesktop(token,Date.now()-1,password);
  assert(!await activeSession(store,token));
});

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('desktop grants rotate once, cannot outlive their fixed deadline and can be revoked independently',
  {skip:!connection},async t=>{
    const file=await fixture(t);
    const schema='desktop_test_'+randomUUID().replaceAll('-','');
    const admin=new pg.Pool({connectionString:connection});
    const url=new URL(connection!);
    url.searchParams.set('options','-c search_path='+schema);
    const pool=new pg.Pool({connectionString:url.href});
    await admin.query('CREATE SCHEMA '+schema);
    t.after(async()=>{
      await pool.end();
      try { await admin.query('DROP SCHEMA '+schema+' CASCADE'); }
      finally { await admin.end(); }
    });
    const sql=await readFile(new URL('../src/desktop-auth-schema.sql',import.meta.url),'utf8');
    await pool.query(sql);
    assert.equal(await desktopLoginId(pool),null);
    assert.equal(await openDesktopSession(pool,'paper',{...credentials,loginId:'owner'}),null);
    assert.equal(await setupDesktopLoginId(pool,loginId),true);
    assert.equal(await setupDesktopLoginId(pool,'second-owner'),false);
    await pool.query(sql);
    assert.equal(await desktopLoginId(pool),loginId);
    assert.equal(await openDesktopSession(pool,'paper',{...credentials,loginId:'wrong'}),null);
    const start=Date.now();
    const a=await openDesktopSession(pool,'paper',credentials);
    assert(a?.refreshToken && a.refreshExpiresAt);
    assert(a.token.length===43 && a.refreshToken.length===43);
    assert(a.expiresAt>=start+12*3600_000 && a.expiresAt<=Date.now()+12*3600_000);
    assert(a.refreshExpiresAt>=start+7*86400_000 && a.refreshExpiresAt<=Date.now()+7*86400_000);
    const serialized=JSON.stringify((await pool.query('SELECT * FROM desktop_sessions')).rows);
    for(const secret of [a.token,a.refreshToken,password,deviceId,loginId]) assert(!serialized.includes(secret));
    const restore={deviceId,refreshToken:a.refreshToken};
    assert.equal(await resumeDesktopSession(pool,'paper',{...restore,deviceId:randomUUID()}),null);
    assert.equal(await resumeDesktopSession(pool,'fixture',restore),null);
    const pair=await Promise.all([resumeDesktopSession(pool,'paper',restore),resumeDesktopSession(pool,'paper',restore)]);
    assert.equal(pair.filter(Boolean).length,1);
    const b=pair.find(x=>x!==null);
    assert(b?.refreshToken);
    assert.notEqual(b.refreshToken,a.refreshToken);
    assert.equal(b.refreshExpiresAt,a.refreshExpiresAt);
    assert(!authorized(a.token));
    assert(await activeSession(pool,b.token));
    // A logout sent just before rotation completed is still honored.
    await endDesktopSession(pool,'paper',a.token,restore);
    assert(!authorized(b.token));
    assert.equal(await resumeDesktopSession(pool,'paper',{deviceId,refreshToken:b.refreshToken}),null);
    const c=await openDesktopSession(pool,'paper',credentials);
    assert(c);
    revoke(c.token); // simulate an empty bearer map after a restart
    const d=await resumeDesktopSession(pool,'paper',{deviceId,refreshToken:c.refreshToken});
    assert(d && d.refreshExpiresAt===c.refreshExpiresAt);
    const other=await openDesktopSession(pool,'paper',{...credentials,deviceId:randomUUID()});
    assert(other);
    const devices=await desktopSessions(pool,d.token);
    assert.equal(devices.length,2);
    const otherGrant=devices.find(x=>!x.current);
    assert(otherGrant && validGrantId(otherGrant.id));
    assert.deepEqual(await revokeDesktopSessions(pool,d.token,otherGrant.id),{ok:true,revoked:1,reauthenticate:false});
    assert(!authorized(other.token));
    assert(await activeSession(pool,d.token));
    assert.deepEqual(await revokeDesktopSessions(pool,d.token,null),{ok:true,revoked:1,reauthenticate:true});
    assert(!authorized(d.token));

    const e=await openDesktopSession(pool,'paper',credentials);
    assert(e);
    await pool.query("UPDATE desktop_sessions SET expires_at=now()-interval '1 second'");
    assert.equal(await resumeDesktopSession(pool,'paper',{deviceId,refreshToken:e.refreshToken}),null);
    assert(!await activeSession(pool,e.token));
    const f=await openDesktopSession(pool,'paper',credentials);
    assert(f);
    await setDesktopLoginId(pool,'changed-id');
    assert(!authorized(f.token));
    assert.equal(await resumeDesktopSession(pool,'paper',{deviceId,refreshToken:f.refreshToken}),null);
    assert.equal(await openDesktopSession(pool,'paper',credentials),null);
    await setDesktopLoginId(pool,loginId);
    const live=await openDesktopSession(pool,'live',credentials);
    assert(live && !live.refreshToken);
    const transient=await openDesktopSession(pool,'paper',{...credentials,remember:false});
    assert(transient && !transient.refreshToken);
    assert(!authorized(live.token));
    assert.deepEqual(await desktopSessions(pool,transient.token),[]);
    await endDesktopSession(pool,'paper',transient.token);
    assert(!authorized(transient.token));
    const g=await openDesktopSession(pool,'paper',credentials);
    assert(g);
    await writeFile(file,'replacement-fixture-password');
    assert.equal(await resumeDesktopSession(pool,'paper',{deviceId,refreshToken:g.refreshToken}),null);
    assert(!await activeSession(pool,g.token));
  });
