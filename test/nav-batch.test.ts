import {strict as assert} from 'node:assert';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import type {PortfolioInput} from '../src/evaluation-portfolio.ts';
import {navTemplate,parseBatch,StaleReview} from '../src/nav-batch.ts';
import {StatementError} from '../src/nav-review.ts';

const source=(name:string)=>readFileSync(new URL('../web/'+name+'.js',import.meta.url),'utf8');
const evaluation=source('evaluation');
const start=evaluation.indexOf('function readStatement(');
const fields=evaluation.slice(start,evaluation.indexOf('root.addEventListener("input"',start));
const ui=runInNewContext(source('nav-batch')+'\n'+fields+'\n({ ...navBatch, readStatement })',
  {timingNames:{none:'없음',intraday:'장중',end:'기말'}});
const valuation=(day:string):PortfolioInput[number]=>({
  day,valuationAt:day+'T14:55:00.120456Z',navKrw:null,externalKrw:null,flowAtEnd:null,
  usdExposure:null,fx:null,fxSource:null,riskFreeDaily:null,costsIncluded:null
});
const days:PortfolioInput=[valuation('2026-01-31'),valuation('2026-02-01'),valuation('2026-02-02'),
  {...valuation('2026-02-03'),navKrw:10000,usdExposure:true,fx:1420.15,fxSource:'KIS'},
  {...valuation('2026-03-03'),usdExposure:false,fx:1250.611},valuation('2026-03-04')];
const through='2026-03-03';
const template=navTemplate(days,'fixture-scope',through,new Set(['2026-02-02']));
const csv:string=ui.template(template);
const parse=(text:string)=>ui.parse(text,template,ui.readStatement);

test('31 closed dates, previous mark, verified FX and missing amounts are kept distinct',()=>{
  assert.equal(template.from,'2026-02-01');
  assert.deepEqual(template.rows.map(x=>x.day),['2026-02-01','2026-02-03','2026-03-03']);
  assert.equal(template.rows[0].previousAt,days[0].valuationAt);
  assert.equal(template.rows[1].previousAt,days[2].valuationAt);
  assert.equal(template.rows[1].fx,1420.15);
  assert.equal(template.rows[2].fx,null);
  assert(csv.includes(',,,,,,,,'));
  assert.throws(()=>parse(csv),/2행/);
});

test('the real CSV preview and server agree on explicit zeros, fees, outstanding cost balances and external flows',()=>{
  const [header,,us,kr]=csv.split('\r\n');
  const text=[header,us.replace('10000,,,,,,,보유','10000,8,2,1,0,0,없음,보유'),
    kr.replace(',,,,,,,,없음',',10500,2,0,0,500,0,기말,없음')].join('\n');
  const rows=parse('\uFEFF'+text);
  const result=parseBatch({rows,confirmed:true},days,template);
  assert.equal(result.length,2);
  assert.equal(result[0].statement.feesKrw,8);
  assert.equal(result[0].statement.outstandingKrw,1);
  assert.equal(result[1].statement.depositKrw,500);
  assert.equal(result[1].statement.fx,null);
  assert.equal(parse(text.replaceAll(',','\t')).length,2);
  assert.throws(()=>parse(text.replace('10000,8','10000,')),/2행/);
  assert.throws(()=>parse(text.replace('10000','9999')),/2행/);
  assert.throws(()=>parse(text.replace('1420.15','1421')),/2행/);
  assert.throws(()=>parse(text+'\n'+text.split('\n')[1]),/중복/);
  assert.throws(()=>parse(text.replace('10500','=1+1')),/3행/);
  assert.throws(()=>parse('KIS,unrecognized'),/제목/);
  assert.throws(()=>parseBatch({rows},days,template),StatementError);
  assert.throws(()=>parseBatch({rows:[rows[0],rows[0]],confirmed:true},days,template),StatementError);
  assert.throws(()=>parseBatch({rows:[rows[0],{...rows[1],taxKrw:null}],confirmed:true},days,template),/2026-03-03/);
  const save=(next:typeof template)=>parseBatch({rows,confirmed:true},days,next);
  assert.throws(()=>save(navTemplate(days,'other-scope',through,new Set())),StaleReview);
  assert.throws(()=>save(navTemplate(days,'fixture-scope',through,new Set(['2026-03-03']))),StaleReview);
  assert.throws(()=>save(navTemplate([...days.slice(0,4),valuation('2026-02-05'),...days.slice(4)],'fixture-scope',through,new Set())),StaleReview);
});
