import { defaultServerAddress, HttpError, serverAddress, type Session, type Snapshot } from "./connection.ts";

export type Mode = Snapshot["mode"];
export type ServerInfo = {
  mode:Mode; demo:boolean; desktopAuth:boolean; loginIdConfigured:boolean;
};
export type Profile = {base:string; loginId:string; deviceId:string; mode:Mode};
type Remembered = Profile & {refreshToken?:string; refreshExpiresAt?:number};
type Receipt = {
  token:string; expiresAt:number; refreshToken?:string; refreshExpiresAt?:number; loginId:string; mode:Mode;
};
export type OwnerSession = Session & {mode:Mode; loginId?:string; expiresAt?:number};
export type IdentityBridge = {
  newDeviceId():string;
  loadProfile():string;
  saveProfile(value:string):boolean;
  forgetProfile():boolean;
  exchange(base:string,path:string,payload:string,token:string):Promise<string>;
};
export const validId = (id:string) => /^[A-Za-z0-9가-힣._-]{3,32}$/.test(id);
const device = (s:string) => typeof s==="string" && /^[a-zA-Z0-9_-]{16,128}$/.test(s);
const opaque = (s?:string):s is string => typeof s==="string" && /^[a-zA-Z0-9_-]{43}$/.test(s);
const validMode = (m:unknown):m is Mode => m==="paper" || m==="fixture" || m==="live";
const storageError = "Windows 자격 증명 관리자를 확인하세요. 로그인 정보를 저장할 수 없습니다.";
const invalid = "로그인 정보를 확인할 수 없습니다. 다시 로그인하세요.";

export function profileAddress(value:string) {
  const base=serverAddress(value);
  if(base.length>320)throw new Error("홈 서버 주소를 확인하세요.");
  return base;
}
export function addressName(base:string) {
  if(base===defaultServerAddress)return "이 PC의 홈 서버";
  return base.replace(/^https?:\/\//,"");
}
function decode(value:string):Remembered|null {
  if(!value)return null;
  let p:Remembered;
  try {
    p=JSON.parse(value);
    if(!p || profileAddress(p.base)!==p.base || !validMode(p.mode) ||
        typeof p.loginId!=="string" || !validId(p.loginId) || !device(p.deviceId))throw Error();
  } catch { throw new Error(storageError); }
  const {base,mode,deviceId,loginId}=p;
  return {base,mode,deviceId,loginId,...(mode!=="live" && opaque(p.refreshToken) &&
    Number.isSafeInteger(p.refreshExpiresAt) ? {refreshToken:p.refreshToken,refreshExpiresAt:p.refreshExpiresAt}:{})};
}

export class DesktopIdentity {
  private bridge:IdentityBridge;
  private pending:Promise<OwnerSession|null>|null=null;
  constructor(bridge:IdentityBridge){this.bridge=bridge;}

  // No API bearer or password is ever serialized. The refresh secret travels
  // only to the same origin where the owner explicitly signed in.
  private read(){ return decode(this.bridge.loadProfile()); }
  profile():Profile|null {
    const p=this.read();
    return p?{base:p.base,mode:p.mode,loginId:p.loginId,deviceId:p.deviceId}:null;
  }
  canResume(){return !!this.read()?.refreshToken;}
  private save(p:Profile,refreshToken?:string,refreshExpiresAt?:number) {
    const {base,loginId,mode,deviceId}=p;
    if(!this.bridge.saveProfile(JSON.stringify({base,loginId,mode,deviceId,refreshToken,refreshExpiresAt})))
      throw new Error(storageError);
  }
  clear(){
    if (!this.bridge.forgetProfile())throw Error(storageError);
  }
  private async call<T>(base:string,path:string,body?:object,token?:string):Promise<T>{
    let wire="";
    try { wire=await this.bridge.exchange(profileAddress(base),path,body?JSON.stringify(body):"",token||""); }
    catch { /* A native exception must never disclose a request or secret. */ }
    const status=Number(wire.slice(0,3));
    if(!wire || wire[3]!=="\n" || !Number.isInteger(status) || status<100)
      throw new Error("홈 서버에 연결할 수 없습니다. 네트워크와 연결 설정을 확인한 후 다시 시도하세요.");
    if(status<200||status>=300) {
      const text=status>=300&&status<400?"안전한 연결을 위해 다른 주소로 이동하지 않았습니다.":
        status===401?(path==="/api/session"?"아이디와 오너 비밀번호를 확인하세요.":invalid):
        status===403?"오너 비밀번호와 계정 권한을 확인하세요.":
        status===409?"홈 서버 환경 또는 계정 설정이 바뀌었습니다. 연결을 확인하세요.":
        status===429?"로그인 시도가 많습니다. 잠시 후 다시 시도하세요.":
        status===400?"아이디와 입력값을 확인하세요.":"홈 서버가 요청을 처리하지 못했습니다.";
      throw new HttpError(status,text);
    }
    try{return JSON.parse(wire.slice(4));}catch{throw Error(invalid);}
  }
  async inspect(base:string){
    const d=await this.call<ServerInfo>(base,"/api/session-info");
    if(d?.desktopAuth!==true||!validMode(d.mode)||typeof d.loginIdConfigured!=="boolean")
      throw Error("홈 서버 버전을 확인하세요. 앱 로그인에 필요한 기능이 없습니다.");
    return d;
  }
  private accept(p:Profile,r:Receipt,remember:boolean):OwnerSession {
    if(!opaque(r.token) || r.loginId!==p.loginId || r.mode!==p.mode || !Number.isSafeInteger(r.expiresAt) ||
       r.expiresAt<=Date.now())throw Error(invalid);
    if(remember && (!opaque(r.refreshToken) || !Number.isSafeInteger(r.refreshExpiresAt) ||
        r.refreshExpiresAt!<=Date.now() || p.mode==="live"))throw Error(invalid);
    this.save(p,remember?r.refreshToken:undefined,remember?r.refreshExpiresAt:undefined);
    return {base:p.base,token:r.token,expiresAt:r.expiresAt,mode:p.mode,loginId:p.loginId};
  }
  async login(origin:string,expected:Mode,loginId:string,password:string,remember:boolean) {
    const base=profileAddress(origin);
    if(!validId(loginId)||!password)throw Error("아이디와 비밀번호를 확인하세요.");
    const info=await this.inspect(base);
    if(info.mode!==expected || !info.loginIdConfigured)throw Error("홈 서버 환경 또는 아이디 등록 상태를 확인하세요.");
    const saved=this.profile();
    const deviceId=(saved?.base===base && saved.mode===info.mode && saved.loginId===loginId)
      ?saved.deviceId:this.bridge.newDeviceId();
    if(!device(deviceId))throw Error(storageError);
    const p={base,loginId,mode:info.mode,deviceId};
    const persist=remember&&info.mode!=="live";
    const r=await this.call<Receipt>(base,"/api/session",
      {desktop:true,loginId,password,remember:persist,deviceId,mode:info.mode});
    return this.establish(p,r,persist);
  }
  private async establish(p:Profile,r:Receipt,persist:boolean){
    try{return this.accept(p,r,persist);}
    catch(e){
      await this.call(p.base,"/api/desktop-logout",{deviceId:p.deviceId,refreshToken:r?.refreshToken},
        opaque(r?.token)?r.token:undefined).catch(()=>{});
      throw e;
    }
  }
  async demo(base:string):Promise<OwnerSession>{
    const info=await this.inspect(base);
    if(info.mode!=="fixture"||!info.demo)throw Error("개발용 합성 계좌에서만 열 수 있습니다.");
    const r=await this.call<Receipt>(base,"/api/demo-session",{});
    if(!opaque(r?.token))throw Error(invalid);
    return {base,token:r.token,mode:info.mode};
  }
  resume(){
    // A stream reconnect and a foreground refresh can expire together. Rotate once.
    return this.pending ??= this.restore().finally(()=>{this.pending=null;});
  }
  private async restore():Promise<OwnerSession|null> {
    const p=this.read();
    if(!p?.refreshToken || !p.refreshExpiresAt)return null;
    if(p.refreshExpiresAt<=Date.now()){
      this.save(p);
      throw new HttpError(401,"자동 로그인 기간이 끝났습니다. 다시 로그인하세요.");
    }
    try {
      const d=await this.inspect(p.base);
      if(!d.loginIdConfigured||d.mode!==p.mode||d.mode==="live")throw new HttpError(409,"연결 환경이 달라졌습니다. 다시 로그인하세요.");
      const r=await this.call<Receipt>(p.base,"/api/desktop-session",
        {deviceId:p.deviceId,refreshToken:p.refreshToken,mode:p.mode});
      if(!r.refreshExpiresAt||r.refreshExpiresAt>p.refreshExpiresAt||r.refreshToken===p.refreshToken)
        throw new HttpError(401,invalid);
      if(this.read()?.refreshToken!==p.refreshToken) {
        await this.call(p.base,"/api/desktop-logout",{deviceId:p.deviceId,refreshToken:r.refreshToken},r.token).catch(()=>{});
        return null;
      }
      return await this.establish(p,r,true);
    }catch(e){
      if(e instanceof HttpError&&[400,401,403,409].includes(e.status)&&this.read()?.refreshToken===p.refreshToken)this.save(p);
      throw e;
    }
  }
  async signOut(session?:OwnerSession,nextId?:string) {
    if(session&&!session.loginId){
      await this.call(session.base,"/api/logout",{},session.token);
      return;
    }
    const p=this.read();
    const base=session?.base??p?.base;
    const same=p&&base===p.base&&(!session||session.loginId===p.loginId);
    if(same){
      try{this.save(nextId&&validId(nextId)?{...p,loginId:nextId}:p);}catch{this.clear();}
    }
    if(base&&(session||same&&p.refreshToken)){
      await this.call(base,"/api/desktop-logout",same?{refreshToken:p.refreshToken,deviceId:p.deviceId}:{},session?.token);
    }
  }
  manage<T>(s:Session,path:"/api/desktop-sessions"|"/api/desktop-login-id",body?:object){
    return this.call<T>(s.base,path,body,s.token);
  }
}
