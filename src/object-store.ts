// 외부 저장소(Cloudflare R2, S3 호환). 밤마다 DB 백업과 90일 지난 AI 호출 본문을 옮겨 집 PC 디스크를 아낀다.
// SDK 없이 AWS Signature V4로 서명한 fetch만 쓴다: 넣기·읽기·지우기·목록 네 가지면 충분하다.
// 자격은 ops/Register-Credentials.ps1 -Provider R2 가 credentials.json의 r2 칸에 저장한다(채팅에 붙여넣지 않는다).
import { createHash, createHmac } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

export type R2Credentials = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string };
export type StoreConfig = { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; bucket: string };
export type ListedObject = { key: string; size: number; modified: string };

export class StoreError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; }
}

/** Valid R2 registration → store config. Anything malformed is treated as "not registered". */
export function r2Config(r2: unknown): StoreConfig | null {
  if (!r2 || typeof r2 !== 'object') return null;
  const v = r2 as Record<string, unknown>;
  const ok = (k: string, re: RegExp) => typeof v[k] === 'string' && re.test(v[k] as string);
  if (!ok('accountId', /^[0-9a-f]{32}$/) || !ok('accessKeyId', /^[A-Za-z0-9]{16,128}$/) ||
      !ok('secretAccessKey', /^[A-Za-z0-9+/=]{16,128}$/) || !ok('bucket', /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/)) return null;
  return {
    endpoint: `https://${v.accountId}.r2.cloudflarestorage.com`,
    region: 'auto',
    accessKeyId: v.accessKeyId as string,
    secretAccessKey: v.secretAccessKey as string,
    bucket: v.bucket as string,
  };
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
/** RFC 3986 encoding as SigV4 wants it; '/' kept in paths. */
export function uriEncode(s: string, keepSlash = false) {
  return Array.from(new TextEncoder().encode(s), (b) => {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) return c;
    return '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }).join('');
}

export type SignInput = {
  method: string; host: string; path: string; query?: Record<string, string>;
  headers?: Record<string, string>; payloadHash: string; date: Date;
  region: string; service?: string; accessKeyId: string; secretAccessKey: string;
};
/** AWS Signature Version 4 header signing. Returns the headers to send (incl. Authorization). */
export function signV4(i: SignInput): Record<string, string> {
  const amzDate = i.date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const service = i.service ?? 's3';
  const headers: Record<string, string> = { ...i.headers, host: i.host, 'x-amz-content-sha256': i.payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(headers).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const query = Object.entries(i.query ?? {}).map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)
    .map(([k, v]) => k + '=' + v).join('&');
  const canonical = [i.method, uriEncode(i.path, true), query, names.map((n) => n + ':' + lower[n] + '\n').join(''), names.join(';'), i.payloadHash].join('\n');
  const scope = `${day}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + i.secretAccessKey, day), i.region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false });
export const validKey = (key: string) => key.length > 0 && key.length <= 900 && !key.startsWith('/') && !/(^|\/)\.\.?(\/|$)/.test(key) && /^[\x21-\x7E]+$/.test(key);

export class ObjectStore {
  config: StoreConfig;
  fetcher: typeof fetch;
  constructor(config: StoreConfig, fetcher: typeof fetch = fetch) { this.config = config; this.fetcher = fetcher; }
  private async send(method: string, key: string, opts: { body?: Uint8Array; query?: Record<string, string>; headers?: Record<string, string> } = {}) {
    if (key && !validKey(key)) throw new StoreError('저장소 키 형식이 올바르지 않습니다.');
    const url = new URL(this.config.endpoint);
    const path = '/' + this.config.bucket + (key ? '/' + key : '');
    const payloadHash = sha256(opts.body ?? '');
    const headers = signV4({ method, host: url.host, path, query: opts.query, headers: opts.headers, payloadHash, date: new Date(),
      region: this.config.region, accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey });
    delete headers.host;
    const qs = new URLSearchParams(opts.query ?? {}).toString();
    let res: Response;
    try {
      res = await this.fetcher(url.origin + uriEncode(path, true) + (qs ? '?' + qs : ''), {
        method, headers, body: opts.body as BodyInit | undefined, signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw new StoreError('외부 저장소에 연결하지 못했습니다.');
    }
    if (method === 'GET' && res.status === 404 && key) return res;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = /<Code>([^<]{1,80})<\/Code>/.exec(text)?.[1] ?? String(res.status);
      throw new StoreError('외부 저장소 요청 실패: ' + code, res.status);
    }
    return res;
  }
  async put(key: string, body: Uint8Array, contentType = 'application/octet-stream') {
    await this.send('PUT', key, { body, headers: { 'content-type': contentType } });
  }
  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.send('GET', key);
    if (res.status === 404) return null;
    return new Uint8Array(await res.arrayBuffer());
  }
  async delete(key: string) { await this.send('DELETE', key); }
  /** Every object under the prefix (all pages). Refuses rather than return a partial list past `max`. */
  async list(prefix: string, max = 1_000_000): Promise<ListedObject[]> {
    const out: ListedObject[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': '1000' };
      if (token) query['continuation-token'] = token;
      const doc = xml.parse(await (await this.send('GET', '', { query })).text())?.ListBucketResult ?? {};
      const items = doc.Contents ? (Array.isArray(doc.Contents) ? doc.Contents : [doc.Contents]) : [];
      for (const c of items) out.push({ key: String(c.Key), size: Number(c.Size ?? 0), modified: String(c.LastModified ?? '') });
      token = doc.IsTruncated === 'true' && doc.NextContinuationToken ? String(doc.NextContinuationToken) : undefined;
      if (token && out.length >= max) throw new StoreError('외부 저장소 목록이 너무 큽니다: ' + prefix);
    } while (token);
    return out;
  }
}
