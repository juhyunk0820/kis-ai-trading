import {allowedNews} from './news-permission.ts';
import type {PoolClient} from 'pg';

type Client = Pick<PoolClient, 'query'>;
type Company = {symbol: string; name: string};
type Edition = {id: string; title: string; summary: string; url: string; date: Date};
export const sbhLicense = 'https://creativecommons.org/licenses/by/4.0/';

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function companyMatcher(company: Company) {
  const name = company.name.trim(), symbol = escapePattern(company.symbol);
  const names: string[] = [];
  // The master contains both Korean and English company names. Avoid matching short US tickers in prose.
  if (name !== company.symbol && name.length >= 2) {
    const term = escapePattern(name).replace(/\s+/g, '\\s*');
    if (/[가-힣]/u.test(name)) names.push('(?<![가-힣A-Za-z0-9])' + term +
      '(?=(?:에서|으로|보다|처럼|에게|은|는|이|가|을|를|와|과|에|의|도|만|로|부터|까지|측)?(?![가-힣A-Za-z0-9]))');
    else names.push('(?<![A-Za-z0-9])' + term + '(?![A-Za-z0-9])');
  }
  const ticker = new RegExp(/^[A-Z]{1,2}$/.test(company.symbol)
    ? '(?:\\$' + symbol + '(?![A-Za-z0-9])|\\(' + symbol + '\\))'
    : '(?<![A-Za-z0-9])' + symbol + '(?![A-Za-z0-9])', 'u');
  const byName = names.length ? new RegExp(names.join('|'), 'iu') : null;
  return (text:string) => ticker.test(text) || !!byName?.test(text);
}
const marketTerms = /코스피|코스닥|코스피200|한국은행|기준금리|원.?달러|미국\s?증시|뉴욕\s?증시|나스닥|다우지수|S&P\s?500|연방준비제도|연준|소비자물가|인플레이션/u;

export function pickCompanyNews(articles: Edition[], companies: Company[], includeMarket: boolean, limit = 6) {
  const matchers = [...new Map(companies.map(c => [c.symbol,c])).values()].map(c => ({symbol:c.symbol, matches:companyMatcher(c)}));
  const linked = [], general = [];
  for (const a of articles) {
    const symbols = matchers.filter(c => c.matches(a.title) || c.matches(a.summary)).map(c => c.symbol);
    if (!symbols.length && !(includeMarket && marketTerms.test(a.title))) continue;
    const article = {...a, date:a.date.toISOString(), source:'SBHNews', license:sbhLicense, symbols};
    if (symbols.length) linked.push(article);
    else general.push(article);
  }
  return [...linked, ...general].slice(0, limit);
}

export async function newsEditions(client: Client, asOf: Date, days = 7) {
  // Each original URL can have multiple immutable editions; only use information received by the cutoff.
  const { rows } = await client.query<Edition>(
    `SELECT id,title,summary,url,date FROM (
       SELECT DISTINCT ON(source_url) id,title,summary,source_url AS url,as_of AS date,(${allowedNews}) AS model_allowed
       FROM research r WHERE id LIKE 'SBH-%' AND received_at <= $1 AND (source_updated_at IS NULL OR source_updated_at<=$1)
         AND as_of BETWEEN $1::timestamptz - make_interval(days=>$2::int) AND $1
       ORDER BY source_url,source_updated_at DESC NULLS LAST,received_at DESC,id DESC
     ) editions WHERE model_allowed ORDER BY date DESC,id`,[asOf,days]);
  return rows;
}

// Match complete names and symbols before running the boundary checks. A
// common prefix (e.g. a fund family) should not trigger thousands of regexes.
export function companyMentions(articles:Edition[], companies:Company[]) {
  type Node = { children: Map<string,Node>; companies?: Company[] };
  const root: Node = {children:new Map()};
  const normalized=(s:string)=>s.toUpperCase().replace(/\s+/gu,'');
  for (const c of companies) {
    for(const key of [c.symbol,c.name]){
      const word=normalized(key);
      if(!word)continue;
      let node=root;
      for(let i=0;i<word.length;i++){
        let child=node.children.get(word[i]);
        if(!child){child={children:new Map()};node.children.set(word[i],child);}
        node=child;
      }
      (node.companies??=[]).push(c);
    }
  }
  const counts=new Map<string,number>();
  const matchers=new Map<Company,ReturnType<typeof companyMatcher>>();
  for (const a of articles) {
    const text=normalized(a.title+'\n'+a.summary), possible=new Set<Company>();
    for(let i=0;i<text.length;i++){
      let node:Node|undefined=root;
      for(let j=i;j<text.length;j++){
        node=node.children.get(text[j]);
        if(!node)break;
        if(node.companies)for(const c of node.companies)possible.add(c);
      }
    }
    for(const c of possible){
      if(!matchers.has(c))matchers.set(c,companyMatcher(c));
      const matches=matchers.get(c)!;
      if(matches(a.title)||matches(a.summary))counts.set(c.symbol,(counts.get(c.symbol)??0)+1);
    }
  }
  return counts;
}

export async function companyNews(client: Client, asOf: Date, companies: Company[], includeMarket = false) {
  return pickCompanyNews(await newsEditions(client,asOf), companies, includeMarket);
}

export async function newsForInstrument(client: Client, market: string, symbol: string) {
  const instrument = await client.query<Company>('SELECT name,symbol FROM instruments WHERE market=$1 AND symbol=$2', [market, symbol]);
  return instrument.rowCount ? companyNews(client, new Date(), instrument.rows) : [];
}

export function articleNotes(articles: {title:string;url:string}[]) {
  if (!articles.length) return '';
  const links = articles.map(a => '- [' + a.title.replace(/[\\\[\]*_`<>]/g, '\\$&') + '](' + a.url.replace(/\(/g,'%28').replace(/\)/g,'%29') + ')');
  return '\n\n**SBHNews 기사 원문**\n\n' + links.join('\n') + '\n\n기사 제목은 원문 표기이며 분석과 해설은 재구성했습니다. [CC BY 4.0](' + sbhLicense + ')';
}
