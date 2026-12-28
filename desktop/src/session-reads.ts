import {useEffect, useMemo, useRef, useState} from "react";
import {HttpError, request, type Session, type Snapshot} from "./connection.ts";

type Scope = Pick<Snapshot, "mode" | "canManageStrategy">;
type Entry = {received:number; value:unknown};
type Check<T> = (value:T)=>boolean;
const sessions = new WeakMap<Session, ReadCache>();

// Only these display queries are reusable. Never store books, orders, actions,
// individual reports, drafts or credentials in a response or a cache key.
const allowed = /^\/api\/(?:market\/(?:KR|US)\/[A-Za-z0-9.-]{1,24}\/(?:sources|health)|market-overview\/(?:KR|US)|market-temperature\?market=(?:KR|US)|semantic\/decisions\?market=(?:KR|US)&day=\d{4}-\d{2}-\d{2}|archive\/reports(?:\?(?:q=[^&]+(?:&kind=[\w-]+)?|kind=[\w-]+))?)$/;

export const denied=(e:unknown)=>e instanceof HttpError&&(e.status===401||e.status===403);
class ReadCache {
  readonly mode:Scope["mode"];
  readonly owner:boolean;
  private session:Session & {expiresAt?:number};
  private closed=false;
  private recent=new Map<string,Entry>();
  private pending=new Map<string,{revision?:string|number;task:Promise<unknown>}>();

  constructor(session:Session,data:Scope) {
    this.session=session;
    this.mode=data.mode;
    this.owner=data.canManageStrategy===true;
  }
  close(){
    this.closed=true;
    this.recent.clear();
    this.pending.clear();
  }
  get active(){
    if(this.session.expiresAt!=null&&Date.now()>=this.session.expiresAt)this.close();
    return !this.closed;
  }
  peek<T>(path:string) {
    if(!this.active)return;
    const entry=this.recent.get(path);
    if(!entry)return;
    const age=Date.now()-entry.received;
    if(age<0||age>=300_000){this.recent.delete(path);return;}
    return entry.value as T;
  }
  // Always revalidate on mount. Concurrent readers of the same revision share
  // one GET. A revision change takes precedence over an older in-flight result.
  async refresh<T>(path:string,check?:Check<T>,revision?:string|number):Promise<T>{
    if(!this.active)throw new HttpError(401,"다시 로그인하세요.");
    if(!allowed.test(path))throw Error("저장할 수 없는 조회입니다.");
    const prior=this.pending.get(path);
    if(prior&&prior.revision===revision)return prior.task as Promise<T>;
    const task=request<T>(this.session.base,path,this.session.token).then(value=>{
      if(!this.active||this.pending.get(path)?.task!==task)throw Error("조회 범위가 변경됐습니다.");
      if(value==null||(check&&!check(value))){
        this.recent.delete(path);
        throw Error("조회 결과가 선택한 범위와 일치하지 않습니다.");
      }
      this.recent.delete(path);
      this.recent.set(path,{received:Date.now(),value});
      if(this.recent.size>32)this.recent.delete(this.recent.keys().next().value!);
      return value;
    }).catch(e=>{
      if(denied(e))this.close();
      else if(this.pending.get(path)?.task===task&&e instanceof HttpError&&e.status<500&&e.status!==429)this.recent.delete(path);
      throw e;
    }).finally(()=>{if(this.pending.get(path)?.task===task)this.pending.delete(path);});
    this.pending.set(path,{task,revision});
    return task;
  }
}

export function clearSessionReads(session:Session){
  sessions.get(session)?.close();
  sessions.delete(session);
}

export function sessionReads(session:Session,data:Scope){
  let store=sessions.get(session);
  if(!store||store.mode!==data.mode||store.owner!==(data.canManageStrategy===true)){
    store?.close();
    store=new ReadCache(session,data);
    sessions.set(session,store);
  }
  return store;
}

export function useSessionRead<T>(session:Session,data:Scope,onExpired:()=>void,path:string|null,
  options:{check?:Check<T>;interval?:number}={}){
  const store=sessionReads(session,data);
  const selection=useMemo(()=>({store,path}),[store,path]);
  const [result,setResult]=useState<{selection:object;value?:T;error?:string}>();
  const latest=useRef({onExpired,check:options.check});
  latest.current={onExpired,check:options.check};
  const interval=options.interval;
  useEffect(()=>{
    if(!path)return;
    let active=true,timer:ReturnType<typeof setTimeout>;
    async function update(key:string) {
      try {
        const value=await store.refresh<T>(key,latest.current.check);
        if(active)setResult({selection,value});
      } catch(e) {
        if(!active)return;
        if(denied(e)){latest.current.onExpired();return;}
        setResult({selection,error:e instanceof Error?e.message:"자료 조회 실패"});
      }
      if(active&&interval)timer=setTimeout(()=>void update(key),interval);
    }
    void update(path);
    return ()=>{active=false;clearTimeout(timer);};
  },[selection,interval]);
  const current=result?.selection===selection?result:null;
  const value=path&&store.active?(current?.value??store.peek<T>(path)):undefined;
  return {value,error:current?.error,previous:value!==undefined&&!current?.value};
}
