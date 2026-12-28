import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DesktopIdentity,profileAddress,validId} from "../src/desktop-identity.ts";
import {defaultServerAddress as local,HttpError} from "../src/connection.ts";

const id="내계정.Test", password="fixture-password";
const remote="https://private.example:9444";
function server(){
  const now=Date.now();
  const bridge={
    credential:"",calls:[],mode:"paper",configured:true,fail:0,
    loadProfile(){return this.credential;},
    saveProfile(value){this.credential=value;return true;},
    forgetProfile(){this.credential="";return true;},
    counter:0,
    newDeviceId(){return "test-device-number-"+ (++this.counter);},
    async exchange(base,path,json,token){
      const body=json?JSON.parse(json):undefined;
      this.calls.push({base,path,body,token});
      if(this.fail===-1)throw Error("transport error "+password);
      if(this.fail>0)return this.fail+"\n";
      if(path==="/api/session-info")return "200\n"+JSON.stringify({
        demo:this.mode==="fixture",mode:this.mode,desktopAuth:true,loginIdConfigured:this.configured,
      });
      if(this.failurePath===path)return this.status+"\n";
      if(path.endsWith("logout"))return '200\n{"ok":true}';
      const renew=path==="/api/desktop-session";
      return "200\n"+JSON.stringify({
        mode:this.mode,loginId:id,token:(renew?"R":"T").repeat(43),expiresAt:now+3600000,
        ...(body?.remember||renew?{refreshToken:(renew?"B":"A").repeat(43),refreshExpiresAt:now+604800000}:{}),
        ...this.override,
      });
    }
  };
  return {app:new DesktopIdentity(bridge),bridge};
}

test("profile IDs and trusted origins are constrained before authentication",()=>{
  for(const x of [id,"tester","dev-1"])assert.ok(validId(x));
  for(const x of ["", "a b","tt","a".repeat(33),"user@home"])assert.ok(!validId(x));
  assert.equal(profileAddress(remote+"/"),remote);
  for(const x of ["http://host.example","https://x:pw@example.test","https://x/path","https://x#evil"])
    assert.throws(()=>profileAddress(x));
  const native=readFileSync(new URL("../windows/TradingDesk/DesktopIdentity.h",import.meta.url),"utf8");
  assert.match(native,/WINHTTP_DISABLE_REDIRECTS/);
  assert.match(native,/CRED_PERSIST_LOCAL_MACHINE/);
});

test("only the chosen endpoint receives credentials, never a second origin or a redirect",async()=>{
  const {app,bridge}=server();
  bridge.failurePath="/api/session";bridge.status=401;
  await assert.rejects(app.login(remote,"paper",id,password,true),e=>e instanceof HttpError&&e.message.includes("오너 비밀번호"));
  bridge.status=307;
  await assert.rejects(app.login(remote,"paper",id,password,true),/다른 주소/);
  assert.equal(bridge.calls.length,4);
  assert.ok(bridge.calls.every(c=>c.base===remote));
  assert.equal(app.profile(),null);
  bridge.failurePath=undefined;
  bridge.mode="fixture";
  const demo=await app.demo(local);
  assert.deepEqual(bridge.calls.at(-1).body,{});
  assert.equal(bridge.calls.at(-1).path,"/api/demo-session");
  await app.signOut(demo);
  assert.equal(bridge.calls.at(-1).path,"/api/logout");
  assert.equal(app.profile(),null);
});

test("unconfigured ID, changed mode, or incompatible server block password transmission",async()=>{
  const {app,bridge}=server();
  bridge.configured=false;
  await assert.rejects(app.login(local,"paper",id,password,true));
  bridge.configured=true;bridge.mode="live";
  await assert.rejects(app.login(local,"paper",id,password,true));
  assert.ok(bridge.calls.every(c=>c.path==="/api/session-info"&&!c.body));
  bridge.exchange=async()=>'200\n{"mode":"paper"}';
  await assert.rejects(app.login(local,"paper",id,password,true),/서버 버전/);
});

test("owner session remembers only the confirmed profile, automatic login is opt-in and unavailable for live",async()=>{
  const {app,bridge}=server();
  const initial=await app.login(local,"paper",id,password,false);
  assert.equal(app.profile().base,local);
  assert.equal(app.canResume(),false);
  assert.equal(await app.resume(),null);
  assert.deepEqual(bridge.calls.at(-1).body,
    {desktop:true,loginId:id,password,deviceId:app.profile().deviceId,mode:"paper",remember:false});
  assert.ok(!bridge.credential.includes(password)&&!bridge.credential.includes(initial.token));
  const device=app.profile().deviceId;
  await app.login(local,"paper",id,password,false);
  assert.equal(app.profile().deviceId,device);
  bridge.mode="live";
  await app.login(remote,"live",id,password,true);
  assert.equal(bridge.calls.at(-1).body.remember,false);
  assert.notEqual(app.profile().deviceId,device);
  assert.equal(app.canResume(),false);
});

test("restart rotates the protected secret exactly once, preserves expiry and signs out the same device",async()=>{
  const {app,bridge}=server();
  const initial=await app.login(remote,"paper",id,password,true);
  const stored=JSON.parse(bridge.credential);
  assert.ok(!bridge.credential.includes(password)&&!bridge.credential.includes(initial.token));
  assert.deepEqual(Object.keys(stored).sort(),["base","deviceId","loginId","mode","refreshExpiresAt","refreshToken"]);
  const restart=new DesktopIdentity(bridge);
  const [a,b]=await Promise.all([restart.resume(),restart.resume()]);
  assert.equal(a,b);
  assert.equal(a.base,remote);
  assert.notEqual(a.token,initial.token);
  const rotated=JSON.parse(bridge.credential);
  assert.notEqual(stored.refreshToken,rotated.refreshToken);
  assert.equal(stored.refreshExpiresAt,rotated.refreshExpiresAt);
  assert.equal(bridge.calls.filter(c=>c.path==="/api/desktop-session").length,1);
  assert.equal(bridge.calls.at(-1).body.refreshToken,stored.refreshToken);
  await restart.signOut(a);
  assert.deepEqual(bridge.calls.at(-1),{base:remote,path:"/api/desktop-logout",token:a.token,
    body:{refreshToken:rotated.refreshToken,deviceId:stored.deviceId}});
  assert.equal(await app.resume(),null);
});

test("offline preserves the grant for retry, explicit logout removes it even offline",async()=>{
  const {app,bridge}=server();
  await app.login(local,"paper",id,password,true);
  bridge.fail=-1;
  await assert.rejects(app.resume(),e=>!e.message.includes(password));
  assert.equal(app.canResume(),true);
  await assert.rejects(app.signOut());
  assert.equal(app.canResume(),false);
});

test("expiry, server revocation, changed environment or deadline extension prevent auto-login",async()=>{
  for(const scenario of ["expired","revoked","changed","extended"]){
    const {app,bridge}=server();
    await app.login(local,"paper",id,password,true);
    if(scenario==="expired")bridge.credential=JSON.stringify({...JSON.parse(bridge.credential),refreshExpiresAt:Date.now()-1});
    if(scenario==="revoked"){bridge.failurePath="/api/desktop-session";bridge.status=401;}
    if(scenario==="changed")bridge.mode="live";
    if(scenario==="extended")bridge.override={refreshExpiresAt:Date.now()+8*86400000};
    await assert.rejects(app.resume(),HttpError);
    assert.equal(app.canResume(),false,scenario);
    if(["expired","changed"].includes(scenario))
      assert.ok(!bridge.calls.some(c=>c.path==="/api/desktop-session"));
  }
});

test("invalid receipt or failed credential storage revokes new access, ID change removes automatic login",async()=>{
  for(const bad of ["store","mismatch"]){
    const {app,bridge}=server();
    if(bad==="store")bridge.saveProfile=()=>false;
    else bridge.override={loginId:"another"};
    await assert.rejects(app.login(local,"paper",id,password,true));
    assert.equal(bridge.calls.at(-1).path,"/api/desktop-logout");
    assert.equal(app.canResume(),false);
  }
  const {app,bridge}=server();
  const session=await app.login(remote,"paper",id,password,true);
  await app.manage(session,"/api/desktop-login-id",{loginId:"new-id",password});
  assert.equal(bridge.calls.at(-1).token,session.token);
  await app.signOut(session,"new-id");
  assert.equal(app.profile().loginId,"new-id");
  assert.equal(app.canResume(),false);
});
