import { setTimeout as delay } from 'node:timers/promises';
import type { AccountMode, KisCredentials } from './types.ts';

type Json = Record<string, unknown>;
export type Params = Record<string, string>;
export interface KisOptions { fetch?: typeof fetch; intervalMs?: number }
export type Page = { body: Json; more: boolean };
/** Invoke the transport at most once, after the token and rate-limit waits. */
export type Dispatch = <T>(start:()=>Promise<T>)=>Promise<T>;

/** A definitive business refusal received from the order endpoint, before an order number was assigned. */
export class KisOrderRejected extends Error {
  readonly code: string;
  constructor(code: string) {
    super('KIS 주문 거절 ('+code+')');
    this.name='KisOrderRejected';
    this.code=code;
  }
}
function isOrderRefusal(mode:AccountMode, code:string, body:Json) {
  if (body.rt_cd !== '1' && body.rt_cd !== '7') return false;
  // A response containing an order number, even in an unexpected shape, always needs reconciliation.
  if (body.output !== undefined && body.output !== null &&
      (typeof body.output !== 'object' || Array.isArray(body.output) ||
       Object.keys(body.output).some(key => !['ODNO','KRX_FWDG_ORD_ORGNO','ORD_TMD'].includes(key) ||
         String((body.output as Json)[key] ?? '').trim() !== ''))) return false;
  // KIS Developers' paper trading notice identifies expired accounts and mismatched account ownership.
  if (mode === 'paper' && ['40910000','90070000'].includes(code)) return true;
  if (!/^(?:APB[KR]\d{4}|\d{8})$/.test(code)) return false;
  // Match a complete refusal statement. Gateway/time-out codes and unrecognized text remain uncertain.
  const reason = string(body.msg1).replace(/^모의투자\s*/, '').replace(/[\s.!]+/g,'');
  return /^(?:장종료(?:되었습니다|입니다)?|장시작전(?:입니다)?|주문가능(?:금액|수량)(?:을|를)?초과(?:하였습니다|했습니다|입니다)?|주문가능(?:금액|수량)(?:이|가)?부족(?:합니다|입니다)?|매도가능수량(?:을)?초과(?:하였습니다|했습니다)?|주문가격이호가단위에맞지않습니다|주문단가가호가단위에맞지않습니다|주문가능시간이아닙니다)$/.test(reason);
}

export function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('KIS 응답 객체 형식 오류');
  return value as Json;
}
export function rows(value: unknown): Json[] {
  if (!Array.isArray(value)) throw new Error('KIS 응답 목록 누락');
  return value.map(object);
}
export function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
export function number(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
export function requiredNumber(value: unknown): number {
  const result = number(value);
  if (result === null) throw new Error('KIS 필수 숫자 누락');
  return result;
}

export class KisHttp {
  readonly mode: AccountMode;
  readonly account: Params;
  #credentials: KisCredentials;
  #base: string;
  #fetch: typeof fetch;
  #interval: number;
  #next = 0;
  #token?: { value: string; until: number };
  #refresh?: Promise<string>;

  constructor(mode: AccountMode, credentials: KisCredentials, options: KisOptions = {}) {
    if (!['live','paper'].includes(mode) || !credentials.appKey || !credentials.appSecret ||
        !/^\d{8}$/.test(credentials.account) || !/^\d{2}$/.test(credentials.product)) throw new Error('KIS 계좌 설정 오류');
    this.mode = mode;
    this.account = { CANO: credentials.account, ACNT_PRDT_CD: credentials.product };
    this.#credentials = {...credentials};
    this.#base = mode === 'paper' ? 'https://openapivts.koreainvestment.com:29443' : 'https://openapi.koreainvestment.com:9443';
    this.#fetch = options.fetch ?? fetch;
    this.#interval = options.intervalMs ?? (mode === 'paper' ? 1050 : 350);
  }
  id(live: string, paper: string) { return this.mode === 'paper' ? paper : live; }
  async #send(url: URL, init: RequestInit, dispatch?: Dispatch) {
    const at = Math.max(Date.now(), this.#next);
    this.#next = at + this.#interval;
    if (at > Date.now()) await delay(at - Date.now());
    const start=()=>this.#fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
    return dispatch ? dispatch(start) : start();
  }
  async #oauth(path: string, fields: Params) {
    const r = await this.#send(new URL(path, this.#base), {
      method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(fields),
    });
    if (!r.ok) throw new Error('KIS 인증 HTTP ' + r.status);
    return object(await r.json());
  }
  async #authenticate() {
    const { appKey, appSecret } = this.#credentials;
    const b = await this.#oauth('/oauth2/tokenP', { grant_type:'client_credentials', appkey:appKey, appsecret:appSecret });
    const token = string(b.access_token), seconds = requiredNumber(b.expires_in);
    if (!token || seconds <= 0) throw new Error('KIS 접근토큰 응답 오류');
    this.#token = {value: token, until: Date.now() + (seconds - Math.min(60, seconds / 10)) * 1000};
    return token;
  }
  async #accessToken() {
    if (this.#token && Date.now() < this.#token.until) return this.#token.value;
    this.#refresh ??= this.#authenticate().finally(() => { this.#refresh = undefined; });
    return this.#refresh;
  }
  async approval() {
    const { appKey, appSecret } = this.#credentials;
    const b = await this.#oauth('/oauth2/Approval', { grant_type:'client_credentials', appkey:appKey, secretkey:appSecret });
    const key = string(b.approval_key);
    if (!key) throw new Error('KIS 소켓 승인키 응답 오류');
    return key;
  }
  async request(path: string, id: string, params: Params, method: 'GET'|'POST' = 'GET', cont = '', dispatch?: Dispatch): Promise<Page> {
    const url = new URL(path, this.#base);
    if (url.origin !== this.#base || !url.pathname.startsWith('/uapi/')) throw new Error('KIS API 경로 오류');
    if (method === 'GET') url.search = new URLSearchParams(params).toString();
    for (let attempt = 0; ; attempt++) {
      const token = await this.#accessToken();
      const r = await this.#send(url, {
        method, headers: { authorization:'Bearer ' + token, appkey:this.#credentials.appKey, appsecret:this.#credentials.appSecret,
          tr_id:id, tr_cont:cont, custtype:'P', 'Content-Type':'application/json; charset=utf-8' },
        ...(method === 'POST' && { body:JSON.stringify(params) }),
      },dispatch);
      const b = object(await r.json());
      if (r.ok && b.rt_cd === '0') return { body:b, more:['M','F'].includes(r.headers.get('tr_cont') ?? '') };
      const code = string(b.msg_cd).match(/^[A-Z0-9]{1,24}$/)?.[0] ?? 'UNKNOWN';
      if (method === 'POST' && r.ok && isOrderRefusal(this.mode,code,b)) throw new KisOrderRejected(code);
      if (method === 'GET' && attempt === 0) {
        if (code === 'EGW00123' || r.status === 401) {
          if (this.#token?.value === token) this.#token = undefined;
          continue;
        }
        if (code === 'EGW00201' || r.status === 429) {
          await delay(Math.max(1000, this.#interval));
          continue;
        }
      }
      throw new Error('KIS ' + id + ' (' + r.status + ', ' + code + ')');
    }
  }
  async *pages(path: string, id: string, params: Params, size: 100|200) {
    const fk = 'CTX_AREA_FK' + size, nk = 'CTX_AREA_NK' + size;
    let a = '', b = '', cont = '';
    const seen = new Set<string>();
    while (true) {
      const page = await this.request(path, id, {...params, [fk]:a, [nk]:b}, 'GET', cont);
      yield page.body;
      if (!page.more) return;
      // Continuation values are opaque broker tokens; retain any padding when echoing them.
      const nextFk = page.body[fk.toLowerCase()], nextNk = page.body[nk.toLowerCase()];
      a = typeof nextFk === 'string' ? nextFk : ''; b = typeof nextNk === 'string' ? nextNk : '';
      const key = JSON.stringify([a,b]);
      if ((!a.trim() && !b.trim()) || seen.has(key)) throw new Error('KIS 연속조회 커서 오류');
      seen.add(key); cont = 'N';
    }
  }
}
