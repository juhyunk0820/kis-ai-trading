import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSbhNews, parseSbhFeed } from '../src/sbh-news.ts';

const now = Date.parse('2026-12-04T06:00Z');
const item = `<item><title>기업 실적 발표</title><description>공개 요약문입니다.</description>
  <category>economy</category><link>https://www.sbhnews.com/news/quarterly-result?ref=rss</link>
  <pubDate>Fri, 04 Dec 2026 04:00:00 GMT</pubDate><atom:updated>2026-12-04T04:00:00Z</atom:updated></item>`;
const rss = (content:string) => '<?xml version="1.0"?><rss version="2.0"><channel><title>SBHNews</title>'+
  '<creativeCommons:license>https://creativecommons.org/licenses/by/4.0/</creativeCommons:license>'+
  content+'</channel></rss>';

test('only attributed SBH economy items at or before observation time are collected', () => {
  const articles = parseSbhFeed(rss(item+item+item.replace('economy','general')+
    item.replace('www.sbhnews.com/','www.sbhnews.com.other.test/')+item.replace('2026-12-04T04:00','2026-12-05T14:00')+
    item.replace('<category>','<creativeCommons:license>other</creativeCommons:license><category>')),now);
  assert.equal(articles.length,1);
  assert.equal(articles[0].url,'https://www.sbhnews.com/news/quarterly-result');
  assert.equal(articles[0].at,'2026-12-04T04:00:00.000Z');
  assert.equal(articles[0].summary,'공개 요약문입니다.');
  assert.throws(()=>parseSbhFeed(rss(item).replace('/by/4.0/','/by-nc/4.0/'),now));
  assert.throws(()=>parseSbhFeed('<!DOCTYPE test>'+rss(item),now));
});

test('the archive differentiates corrections and reversions without overwriting previous evidence', () => {
  const versions = [item,item.replace('공개 요약문','수정 요약문'),item.replace('T04:00:00','T05:00:00')];
  const articles = parseSbhFeed(rss(versions.join('')+item),now);
  assert.equal(articles.length,3);
  assert.equal(new Set(articles.map(i=>i.url)).size,1);
  assert.equal(new Set(articles.map(i=>i.id)).size,3);
});

test('polling reuses server validators, retains them on 304 and observes Retry-After', async () => {
  const good = await fetchSbhNews({},async () => new Response(rss(item),{
    headers:{etag:'"v1"','Last-Modified':'Fri, 04 Dec 2026 04:00:00 GMT'},
  }),now);
  assert.ok(good.ok);
  assert.equal(good.articles.length,1);
  const same = await fetchSbhNews(good.cache,async (url,init) => {
    assert.equal(url,'https://www.sbhnews.com/feed.xml');
    const headers=new Headers(init?.headers);
    assert.equal(headers.get('if-none-match'),'"v1"');
    assert.equal(headers.get('if-modified-since'),good.cache.lastModified);
    return new Response(null,{status:304});
  },now);
  assert.equal(same.ok,true);
  assert.equal(same.articles.length,0);
  assert.equal(same.cache.count,1);
  for (const retryAfter of ['3600','Fri, 04 Dec 2026 07:00:00 GMT']) {
    const limited = await fetchSbhNews(same.cache,async () => new Response('',{status:429,headers:{'Retry-After':retryAfter}}),now);
    assert.equal(limited.cache.nextAt,'2026-12-04T07:00:00.000Z');
    assert.equal(limited.cache.etag,'"v1"');
    assert.equal(limited.ok,false);
  }
});

test('an invalid or oversized body cannot replace cached validators', async () => {
  const previous = {etag:'"old"'};
  for (const body of ['<html>temporary</html>','x'.repeat(2_000_001)]) {
    const response = await fetchSbhNews(previous,async()=>new Response(body,{headers:{etag:'"new"'}}),now);
    assert.equal(response.ok,false);
    assert.equal(response.cache.etag,'"old"');
    assert.equal(response.articles.length,0);
  }
});
