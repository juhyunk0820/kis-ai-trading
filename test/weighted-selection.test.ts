import assert from 'node:assert/strict';
import test from 'node:test';
import {defaultScoring,validateStrategyDraft,StrategyError} from '../src/strategy-settings.ts';
import {scoreRows,priceMetrics} from '../src/weighted-selection.ts';
import {companyMentions,pickCompanyNews} from '../src/company-news.ts';

const draft={limit:2,ranking:'weighted',preferHeld:true,maxAgeDays:8,minChangePct:null,maxChangePct:null,minVolume:null,prompt:'검증'};
test('종합 설정은 유효한 기간과 6개 정수 가중치가 필요하다',()=>{
  assert.deepEqual(validateStrategyDraft({...draft,scoring:defaultScoring}).scoring,defaultScoring);
  for(const scoring of [null,undefined,{}, {...defaultScoring,lookback:4},{...defaultScoring,lookback:61},
    {...defaultScoring,newsDays:31},{...defaultScoring,newsDays:0},{...defaultScoring,extra:1},
    ...[{size:NaN},{trend:0.5},{stability:-1},{extra:1},{liquidity:101},{news:'20'},
      {liquidity:0,financial:0,news:0,stability:0,trend:0,size:0}].map(w=>({...defaultScoring,weights:{...defaultScoring.weights,...w}}))]){
    assert.throws(()=>validateStrategyDraft({...draft,scoring}),StrategyError);
  }
});
test('거래대금은 N일, 추세와 표준편차는 N+1개 종가로 계산하고 결측을 보존한다',()=>{
  const a=priceMetrics({closes:[110,100,100],volumes:[50,100,99999]},2);
  assert.equal(a.liquidity,7750);
  assert.ok(Math.abs(a.trend!-.1)<1e-9&&Math.abs(a.stability!-.05)<1e-9);
  assert.deepEqual(priceMetrics({closes:[110,100],volumes:[null,100]},2),{liquidity:null,trend:null,stability:null});
});
test('동점은 평균 백분위, 결측은 50, 낮은 변동성 우대, 보유 우선은 별도로 적용한다',()=>{
  const sample=(symbol:string,held:number,liquidity:number|null,stability:number|null)=>({
    symbol,name:symbol,held,metrics:{liquidity,size:null,financial:80,trend:1,stability,news:0}});
  const rows=[sample('D',1,0,8),sample('B',0,10,4),sample('C',0,null,null),sample('A',0,10,2)];
  const config={...defaultScoring,weights:{liquidity:2,size:0,financial:0,trend:0,stability:1,news:0}};
  const {ranked,selection}=scoreRows(rows,config,false);
  assert.deepEqual(ranked.map(r=>[r.symbol,r.selection.score]),[['A',83.33],['B',66.67],['C',50],['D',0]]);
  assert.deepEqual(selection.coverage,{liquidity:3,size:0,financial:4,trend:4,stability:3,news:4});
  assert.equal(ranked[0].selection.factors.news,50);
  assert.equal(ranked[0].selection.factors.financial,80);
  assert.equal(scoreRows(rows,config,true).ranked[0].symbol,'D');
});
test('전체 종목의 뉴스 집계는 상세 기사 연결과 동일하며 한 기사에서 반복해도 한 번이다',()=>{
  const companies=[{name:'애질런트',symbol:'A'},{name:'삼성전자',symbol:'005930'},{name:'한 국',symbol:'QQQ'}];
  const articles=['A report','$A 거래','삼성전자서비스','삼성전자와 한국','QQQ 한국'].map((title,i)=>({id:String(i),title,summary:title,date:new Date(),url:'x'}));
  const counted=companyMentions(articles,companies);
  for(const c of companies)assert.equal(counted.get(c.symbol),pickCompanyNews(articles,[c],false).length);
});
test('이름이 같은 접두사로 시작해도 정확한 종목만 집계하고 종목명과 코드의 중복을 제거한다',()=>{
  const companies=Array.from({length:1000},(_,i)=>({symbol:'EX'+i,name:'Issuer '+i}));
  const articles=['Issuer 19 EX19 issuer19','EX193','Issuer 1930','Issuer 19'].map((title,i)=>
    ({id:String(i),title,summary:'',date:new Date(),url:'x'+i}));
  const counts=companyMentions(articles,companies);
  assert.deepEqual([...counts.entries()].sort(),[['EX19',2],['EX193',1]]);
});
