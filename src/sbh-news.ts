import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { db, transaction } from './db.ts';

const feedUrl = 'https://www.sbhnews.com/feed.xml';
const license = 'https://creativecommons.org/licenses/by/4.0/';
const interval = 15 * 60_000;
const maxBytes = 2_000_000;
const stateKey = 'news-SBH';
type Cache = { etag?: string; lastModified?: string; nextAt?: string; count?: number };
type Article = {id:string; url:string; title:string; summary:string; at:string; updated:string|null};
type Poll = {ok:boolean; message:string; articles:Article[]; cache:Cache};
const list = <T>(v:T | T[] | undefined): T[] => v === undefined ? [] : Array.isArray(v) ? v : [v];

function cleanArticle(item:Record<string,unknown>, now:number): Article | null {
  if (!list(item.category).includes('economy')) return null;
  if (item['creativeCommons:license'] && item['creativeCommons:license'] !== license) return null;
  const {title,description,link,pubDate} = item;
  if (typeof title !== 'string' || !title || title.length > 1000 ||
      typeof description !== 'string' || !description || description.length > 5000 ||
      typeof link !== 'string' || link.length > 2000 || typeof pubDate !== 'string') return null;
  const url = URL.parse(link);
  if (!url || url.origin !== 'https://www.sbhnews.com' || url.username || url.password ||
      !/^\/news\/[^/]+\/?$/.test(url.pathname)) return null;
  url.search = '';
  url.hash = '';
  const published = Date.parse(pubDate);
  const revised = item['atom:updated'] === undefined ? null : Date.parse(String(item['atom:updated']));
  if (!Number.isFinite(published) || published > now ||
      (revised !== null && (!Number.isFinite(revised) || revised > now))) return null;
  const at = new Date(published).toISOString(), updated = revised === null ? null : new Date(revised).toISOString();
  const id = 'SBH-' + createHash('sha256').update(JSON.stringify([url.href,title,description,at,updated])).digest('hex').slice(0,32);
  return {id,url:url.href,title,summary:description,at,updated};
}

export function parseSbhFeed(xml:string, now=Date.now()) {
  if (Buffer.byteLength(xml) > maxBytes || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('SBH RSS 형식 확인 대기');
  const channel = new XMLParser({ ignoreAttributes:false, parseTagValue:false, maxNestedTags:40 }).parse(xml)?.rss?.channel;
  if (channel?.title !== 'SBHNews' || channel['creativeCommons:license'] !== license)
    throw Error('SBH RSS 발행처·재사용 표시 확인 대기');
  const articles = new Map<string,Article>();
  for (const item of list(channel.item).slice(0,200)) {
    if (item && typeof item === 'object') {
      const article = cleanArticle(item,now);
      if (article) articles.set(article.id,article);
    }
  }
  return [...articles.values()];
}

async function limitedText(response:Response) {
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) throw Error('SBH RSS 크기 확인 대기');
  const reader = response.body.getReader(), chunks:Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw Error('SBH RSS 크기 확인 대기');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchSbhNews(cache:Cache, fetcher:typeof fetch=fetch, now=Date.now()):Promise<Poll> {
  const headers:Record<string,string> = {Accept:'application/rss+xml, application/xml'};
  if (cache.etag) headers['If-None-Match'] = cache.etag;
  if (cache.lastModified) headers['If-Modified-Since'] = cache.lastModified;
  const nextAt = new Date(now + interval).toISOString();
  try {
    const response = await fetcher(feedUrl,{headers,redirect:'error',signal:AbortSignal.timeout(10_000)});
    if (response.status === 304 && (cache.etag || cache.lastModified))
      return {ok:true,message:'SBH 경제 기사 변경 없음',articles:[],cache:{...cache,nextAt}};
    if (response.status === 429 || response.status === 503) {
      const retry = response.headers.get('Retry-After') ?? '';
      const at = /^\d+$/.test(retry) ? now + Number(retry)*1000 : Date.parse(retry);
      const resume = Number.isFinite(at) && at <= 8.64e15 ? Math.max(at,now+interval) : now+interval;
      await response.body?.cancel();
      return {ok:false,message:'SBH 뉴스 재조회 대기 ('+response.status+')',articles:[],cache:{...cache,nextAt:new Date(resume).toISOString()}};
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('SBH RSS 응답 확인 대기');
    }
    const articles = parseSbhFeed(await limitedText(response),now);
    return {ok:true,message:'SBH 경제 기사 '+articles.length+'건 확인',articles,cache:{
      etag:response.headers.get('etag') ?? undefined,lastModified:response.headers.get('last-modified') ?? undefined,
      nextAt,count:articles.length,
    }};
  } catch {
    return {ok:false,message:'SBH 뉴스 피드·재사용 표시 확인 대기',articles:[],cache:{...cache,nextAt}};
  }
}

async function collectSbhNews() {
  const cache:Cache = (await db.query('SELECT value FROM worker_state WHERE key=$1',[stateKey])).rows[0]?.value ?? {};
  const now = Date.now();
  if (cache.nextAt && Date.parse(cache.nextAt) > now) return Date.parse(cache.nextAt);
  const result = await fetchSbhNews(cache,fetch,now);
  await transaction(async c => {
    if (result.articles.length) await c.query(`
      INSERT INTO research(id,market,title,summary,source_url,as_of,received_at,source_updated_at,source_license,model_allowed)
      SELECT id,'WORLD',title,summary,url,at,now(),updated,$2,true
      FROM jsonb_to_recordset($1) AS t(id text,title text,summary text,url text,at timestamptz,updated timestamptz)
      ON CONFLICT(id) DO NOTHING`,[JSON.stringify(result.articles),license]);
    await c.query(`INSERT INTO worker_state(key,value) VALUES($1,$2)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=now()`,
      [stateKey,JSON.stringify({...result.cache,ok:result.ok,message:result.message})]);
  });
  return Date.parse(result.cache.nextAt!);
}

// A slow public RSS request runs separately from the market worker's order and balance checks.
export function createSbhPoller() {
  let next = 0, pending: Promise<void>|null = null;
  return {
    tick() {
      if (pending || Date.now() < next) return;
      pending = collectSbhNews().then(at => { next=at; }, () => { next=Date.now()+interval; })
        .finally(() => { pending=null; });
    },
    async settle() { await pending; },
  };
}
