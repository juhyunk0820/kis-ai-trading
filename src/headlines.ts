import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { db } from './db.ts';
import { setState } from './market-data.ts';
const feeds = [
  ['Fed', 'https://www.federalreserve.gov/feeds/press_all.xml'],
  ['ECB', 'https://www.ecb.europa.eu/rss/press.html'],
] as const;
export function parseHeadlines(xml: string, host: string) {
  if (xml.length > 3_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('피드 형식 오류');
  const tree = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false }).parse(
    xml,
  );
  const list = tree.rss?.channel?.item ?? tree.RDF?.item ?? [];
  return (Array.isArray(list) ? list : [list]).slice(0, 35).flatMap((item) => {
    if (typeof item.title !== 'string' || typeof item.link !== 'string') return [];
    let url: URL;
    try {
      url = new URL(item.link);
    } catch {
      return [];
    }
    const published = new Date(item.pubDate ?? item.date);
    if (url.protocol !== 'https:' || url.hostname !== host || !Number.isFinite(published.valueOf()))
      return [];
    return [{ title: item.title.slice(0, 400), url: url.href, at: published.toISOString() }];
  });
}
export async function collectHeadlines() {
  for (const [name, url] of feeds) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
      if (!r.ok) throw Error();
      const items = parseHeadlines(await r.text(), new URL(url).hostname);
      if (!items.length) throw Error();
      for (const item of items) {
        const id = name + '-' + createHash('sha256').update(item.url).digest('hex').slice(0, 14);
        await db.query(
          "INSERT INTO research(id,market,title,summary,source_url,as_of,model_allowed) VALUES($1,'WORLD',$2,$3,$4,$5,true) ON CONFLICT DO NOTHING",
          [id, item.title, name + ' 공식 발표', item.url, item.at],
        );
      }
      await setState('news-' + name, { ok: true, count: items.length });
    } catch {
      await setState('news-' + name, { ok: false });
    }
  }
}
