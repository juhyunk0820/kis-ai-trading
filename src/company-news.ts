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

export async function companyNews(client: Client, asOf: Date, companies: Company[], includeMarket = false) {
  // Each original URL can have multiple immutable editions; only use information received by the cutoff.
  const { rows } = await client.query<Edition>(
    `SELECT id,title,summary,url,date FROM (
       SELECT DISTINCT ON(source_url) id,title,summary,source_url AS url,as_of AS date
       FROM research WHERE id LIKE 'SBH-%' AND model_allowed AND received_at <= $1
         AND as_of BETWEEN $1::timestamptz - interval '7 days' AND $1
       ORDER BY source_url,source_updated_at DESC NULLS LAST,received_at DESC,id DESC
     ) editions ORDER BY date DESC,id`,[asOf]);
  return pickCompanyNews(rows, companies, includeMarket);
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
