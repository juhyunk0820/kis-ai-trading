import test from 'node:test';
import assert from 'node:assert/strict';
import {articleNotes, pickCompanyNews} from '../src/company-news.ts';

test('company news distinguishes named issuers, short tickers and market-wide reports', () => {
  const rows = ['삼성전자서비스 실적', '삼성전자가 공시', '미국 증시 개장', 'A new quarter', '$A 실적'].map((title,i) =>
    ({id:String(i), title, summary:'', date:new Date(), url:'https://www.sbhnews.com/news/'+i}));
  const samsung = {name:'삼성전자',symbol:'005930'};
  assert.deepEqual(pickCompanyNews(rows,[samsung],false).map(a=>a.title), ['삼성전자가 공시']);
  const results = pickCompanyNews(rows,[samsung,{name:'애질런트 테크놀로지스',symbol:'A'}],true);
  assert.deepEqual(results.map(a=>a.symbols), [['005930'],['A'],[]]);
  assert.match(articleNotes(results), /creativecommons\.org\/licenses\/by\/4\.0/);
});
