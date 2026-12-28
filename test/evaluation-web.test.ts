import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { linkOutcomes, scoreOutcomes } from '../src/evaluation.ts';
import { syntheticEvaluation } from '../src/evaluation-fixture.ts';

const web = (file:string) => readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
const app = web('app.js');
const source = app.slice(0,app.indexOf('const input = ')) + '\n' + web('evaluation.js') + '\nevaluationView';
const fixture = () => {
  const input = syntheticEvaluation();
  const result = scoreOutcomes(input,linkOutcomes(input));
  return {...result,total:result.records.length,offset:0,revision:'abcd'.repeat(16),stale:false};
};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function browser(request:(path:string,body?:unknown) => Promise<unknown>, owner=true,mode='fixture') {
  const listeners: Record<string,(event:unknown) => void> = {};
  const comparison={innerHTML:''};
  const proof={innerHTML:'',hidden:true};
  const root = {
    innerHTML:'', replaceChildren(){this.innerHTML='';},
    querySelector(key:string){return key==='.ev-comparison'?comparison:key==='.ev-comparison-proof'?proof:null;},
    addEventListener(name:string, fn:(event:unknown)=>void){listeners[name]=fn;},
  };
  const snapshot = {canManageStrategy:owner,mode};
  const view = runInNewContext(source,{request,snapshot,crypto:webcrypto,URLSearchParams,document:{getElementById:()=>root},
    FormData:class { constructor(form:{fields:Record<string,string>}){return Object.entries(form.fields);} }});
  const click = (dataset:Record<string,string>) => listeners.click({target:{closest:()=>({dataset})}});
  const filter = (key:string,value:string) => listeners.change({target:{dataset:{evFilter:key},value}});
  const submit = async(fields:Record<string,string|undefined>,dataset:Record<string,string>={evReview:''})=>{
    const alert={textContent:''};
    await listeners.submit({target:{dataset,fields,querySelector:()=>alert},preventDefault(){}});
    return alert.textContent;
  };
  return {view,root,click,filter,submit,snapshot,comparison,proof};
}

test('평가 화면은 오너만 조회하며 로그아웃 뒤 도착한 결과를 폐기한다', async () => {
  let calls = 0;
  const guest = browser(async () => { calls++; return fixture(); },false);
  await guest.view.open();
  assert.equal(calls,0);
  const owner = browser(async () => fixture());
  const pending = owner.view.open();
  owner.view.reset();
  await pending;
  assert.equal(owner.root.innerHTML,'');
});

test('판단 추적은 근거와 실현손익을 분리하고, 조회 시 서버의 문자열을 실행하지 않는다', async () => {
  const data = fixture();
  const paths:string[] = [];
  const apple = data.records.findIndex(r => r.symbol==='AAPL');
  data.records[apple].reason = '<img src=x onerror=alert(1)>';
  data.records[apple].evidence = ['<script>unsafe</script>'];
  data.groups[0].model = '<script>unsafe</script>';
  const {root,view,click,filter} = browser(async path => { paths.push(path); return data; });
  await view.open();
  click({evIndex:String(apple)});
  assert.match(root.innerHTML,/합성 예시/);
  assert.match(root.innerHTML,/\+7\.00%p/);
  assert.match(root.innerHTML,/-26 USD/);
  assert.match(root.innerHTML,/&lt;img/);
  assert.doesNotMatch(root.innerHTML,/<img|<script>/);
  click({evH:'20'});
  assert.match(root.innerHTML,/20일 평가/);
  click({evIndex:String(data.records.findIndex(r => r.kind==='unselected'))});
  assert.match(root.innerHTML,/명시적 보류 기록이 없습니다/);
  assert.doesNotMatch(root.innerHTML,/체결가 기준 방향 성과/);
  click({evTab:'stats'});
  assert.match(root.innerHTML,/평가 가능한 건수/);
  assert.doesNotMatch(root.innerHTML,/<script>/);
  assert.equal(paths.length,1);
  click({evTab:'trace'});
  filter('market','US');
  await tick();
  filter('kind','hold');
  await tick();
  click({evPage:'1'});
  await tick();
  const query = new URL(paths.at(-1)!,'https://example.test').searchParams;
  assert.deepEqual([query.get('market'),query.get('kind'),query.get('offset'),query.get('revision')],['US','hold','50',data.revision]);
  click({evReload:''});
  await tick();
  assert.equal(paths.at(-1),'/api/evaluations?offset=0&limit=50&market=US&kind=hold');
});

test('평가가 비어 있거나 지연·실패한 경우와 평가본 교체를 구별한다', async () => {
  const data = fixture();
  const cases = [
    [{...data,stale:true},/직전 성공본/],
    [{...data,runCount:0,records:[]},/저장된 판단이 없습니다/],
    [{...data,total:0,records:[]},/필터 초기화/],
    [{status:503},/첫 평가를 불러오지 못했습니다/],
    [{status:409},/새 평가본/],
    [{status:403},/오너 로그인/],
  ] as const;
  for (const [result,expected] of cases) {
    const {view,root} = browser(async () => { if ('status' in result) throw result; return result; });
    await view.open();
    assert.match(root.innerHTML,expected);
  }
});

test('판단과 관측 표식을 추적하고 연결이 불확실한 주문은 체결로 표시하지 않는다', async () => {
  const data=fixture(), i=data.records.findIndex(r=>r.symbol==='AAPL');
  const row=data.records[i];
  Object.assign(row,{executionState:'unconfirmed',decisionRef:'decision:plan-US-2026-11-02:S1',executionIssue:'주문 재확인 <script>'});
  Object.assign(row.order!,{observationRef:'observation:14',status:'filled'});
  const {view,root,click}=browser(async()=>data);
  await view.open();
  click({evIndex:String(i)});
  assert.match(root.innerHTML,/decision:plan-US-2026-11-02:S1/);
  assert.match(root.innerHTML,/observation:14/);
  assert.match(root.innerHTML,/주문 재확인 &lt;script&gt;/);
  assert.match(root.innerHTML,/체결 상태 미확인/);
  assert.doesNotMatch(root.innerHTML,/전량 체결/);
});

const day='2026-12-03';
const nav={
  day, previous:'2026-12-02', next:null, revision:0, history:[],
  valuation:{at:day+'T14:30:00Z',previousAt:'2026-12-02T14:50:00.123456Z',navKrw:null,usdExposure:true,fx:1350.012345},period:null,
};
const review={navKrw:1120,feesKrw:2,taxKrw:3,outstandingKrw:1,depositKrw:100,withdrawalKrw:0,timing:'end',usdExposure:true,fx:1350.012345};
const fields=Object.fromEntries(Object.entries({...review,confirmed:'on'}).map(([k,v])=>[k,String(v)]));
const saved={...nav,revision:1,history:[{...review,revision:1,reviewedAt:'2026-12-04T00:00:00Z'}],
  period:{from:nav.previous,to:day,netPnlKrw:19,returnPct:1.9,drawdownPct:0,externalKrw:100,feesKrw:2,taxKrw:3,reason:null}};

test('모의 오너 전용 명세는 평가본 발행 전에도 조회하며 세션 종료 후에는 폐기한다', async()=>{
  for(const [owner,mode] of [[false,'paper'],[true,'live'],[true,'fixture']] as const){
    const a=browser(async()=>assert.fail('blocked'),owner,mode);
    await a.view.openReview();
    assert.equal(a.root.innerHTML,'');
  }
  const h=browser(async(path)=>{if(path.includes('/evaluations?'))throw {status:503};return nav;},true,'paper');
  await h.view.open();
  assert.match(h.root.innerHTML,/일별 명세 확인/);
  h.click({evTab:'nav'});
  await tick();
  assert.match(h.root.innerHTML,/23:30:00 KST/);
  assert.match(h.root.innerHTML,/name="taxKrw"[^>]*value=""/);
  const stale=h.view.openReview();
  h.view.reset();
  await stale;
  assert.equal(h.root.innerHTML,'');
});

test('명세 입력은 공란·미승인·시점 오류를 거르고, 저장 뒤 구간 손익과 이력을 보여준다',async()=>{
  const calls:Array<{path:string;body?:unknown}>=[];
  const h=browser(async(path,body)=>{calls.push({path,body}); return body?saved:nav;},true,'paper');
  await h.view.openReview();
  for(const bad of [{confirmed:''},{taxKrw:''},{timing:'none'},{depositKrw:'-2'},{feesKrw:'0.001'}])
    assert.ok(await h.submit({...fields,...bad}));
  assert.equal(calls.length,1);
  await h.submit({...fields,fx:'2000'});
  assert.equal(calls.length,2);
  assert.equal(calls[1].path,'/api/evaluation/nav');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].body)),{...review,day,valuationAt:nav.valuation.at,previousAt:nav.valuation.previousAt,expectedRevision:0,confirmed:true});
  assert.match(h.root.innerHTML,/\+1\.90%/);
  assert.match(h.root.innerHTML,/19원/);
  assert.match(h.root.innerHTML,/정정 이력/);
  assert.match(h.root.innerHTML,/name="taxKrw"[^>]*value="3"/);
  assert.match(h.root.innerHTML,/수동/);
});

test('정정 충돌은 자동으로 다시 저장하지 않고 선택일을 재조회한다',async()=>{
  const paths:string[]=[];
  const h=browser(async(path,body)=>{paths.push(path);if(body)throw {status:409};return paths.length===1?nav:saved;},true,'paper');
  await h.view.openReview();
  await h.submit(fields);
  assert.deepEqual(paths,['/api/evaluation/nav','/api/evaluation/nav','/api/evaluation/nav?day='+day]);
  assert.match(h.root.innerHTML,/다시 확인/);
  assert.match(h.root.innerHTML,/19원/);
});

test('증권사 명세의 검증 오류를 표시하고 장중 입출금과 달러 미보유도 명시적으로 제출한다',async()=>{
  let sent:unknown;
  const h=browser(async(_path,body)=>{
    if(body){sent=body;throw {status:422,message:'증권사 순자산과 미반영 비용 잔액을 확인하세요.'};}
    return {...nav,valuation:{...nav.valuation,usdExposure:null}};
  },true,'paper');
  await h.view.openReview();
  const alert=await h.submit({...fields,timing:'intraday',usdExposure:'false',withdrawalKrw:'100'});
  assert.match(alert,/미반영 비용 잔액/);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)),{...review,day,valuationAt:nav.valuation.at,previousAt:nav.valuation.previousAt,expectedRevision:0,confirmed:true,
    timing:'intraday',withdrawalKrw:100,usdExposure:false,fx:null});
});

test('명세의 기준 시점과 날짜를 고정하고 계좌 전환·평가 누락 시 저장을 막는다',async()=>{
  const calls:string[]=[];
  const h=browser(async path=>{
    calls.push(path);
    if(path.includes('day='))return {...nav,valuation:null};
    return nav;
  },true,'paper');
  await h.view.openReview();
  h.click({evDay:nav.previous});
  await tick();
  assert.match(h.root.innerHTML,/평가 기록 없음/);
  assert.doesNotMatch(h.root.innerHTML,/명세 저장/);
  await h.submit(fields);
  await h.view.openReview();
  h.snapshot.canManageStrategy=false;
  await h.submit(fields);
  assert.deepEqual(calls,['/api/evaluation/nav','/api/evaluation/nav?day='+nav.previous,'/api/evaluation/nav']);
});

test('판단 상세 링크는 동일 평가 시각의 원본으로 이어지고, 합성 화면은 원본 링크를 만들지 않는다',async()=>{
  const ref='decision:plan-US-2026-11-02:S1',at='2026-12-04T00:00:00Z';
  const calls:string[]=[];
  let click!:(e:unknown)=>Promise<void>;
  const snapshot={mode:'paper',canManageStrategy:true};
  const ctx={snapshot,URLSearchParams,epoch:1,dialogContext:null,dialog:()=>{},
    request:async(path:string)=>{calls.push(path);throw Error('offline');},
    document:{getElementById:()=>({open:true}),addEventListener:(k:string,fn:typeof click)=>{if(k==='click')click=fn;}}};
  const view=runInNewContext(app.slice(0,app.indexOf('const input = '))+'\n'+web('ontology.js')+'\nontologyView',ctx);
  const row={decisionRef:ref,market:'US',day:'2026-11-02'};
  assert.match(view.evaluation(row,at),/data-onto="evaluated"/);
  await click({target:{closest:()=>({dataset:{onto:'evaluated',oref:ref,at}})}});
  const url=new URL(calls[0],'https://example.test');
  assert.deepEqual([url.pathname,url.searchParams.get('ref'),url.searchParams.get('outcomeAsOf')],['/api/semantic/decision',ref,at]);
  snapshot.mode='fixture';
  assert.doesNotMatch(view.evaluation(row,at),/data-onto="evaluated"/);
});

const comparisonPath='/api/evaluation/cohorts';
const interval={market:'US',from:'2026-11-02',to:'2026-11-04'};
const fixed={...interval,id:'ac65f2a9-9b87-49cb-ba49-6f053318c01f',kind:'auto',verified:2,expected:3,
  frozenAt:'2026-11-05T03:20:00Z',digest:'0f94'.repeat(16)};
const selected={
  cohort:fixed,note:'원본 <script> 점검',sessions:[
    {day:interval.from,marker:'plan-US-2026-11-02',split:'review',eligible:true,count:17,reason:null,archived:true},
    {day:'2026-11-03',marker:'plan-US-2026-11-03',split:'holdout',eligible:true,count:23,reason:null,archived:false},
    {day:interval.to,marker:'<img>',split:'pending',eligible:false,count:0,reason:'실행 기록 <누락>',archived:false}
  ],
};

test('장기 비교는 오너의 모의·합성 화면에서만 별도 조회하고 미완료 평가본에 의존하지 않는다',async()=>{
  for(const [owner,mode] of [[false,'paper'],[true,'live'],[true,'fixture'],[true,'paper']] as const){
    const paths:string[]=[];
    const h=browser(async path=>{
      paths.push(path);
      if(path!==comparisonPath)throw {status:503};
      return {items:[],note:'고정 대기'};
    },owner,mode);
    await h.view.open();
    const allowed=owner&&mode!=='live';
    assert.equal(h.root.innerHTML.includes('장기 비교'),allowed);
    h.click({evTab:'cohorts'});
    await tick();
    assert.equal(paths.includes(comparisonPath),allowed);
    assert.equal(h.root.innerHTML.includes('고정 대기'),allowed);
  }
});

test('고정 집단은 다시 조회해 검토·검증·보류 회차와 표본 수를 구분한다',async()=>{
  const paths:string[]=[];
  const h=browser(async path=>{
    paths.push(path);
    return path===comparisonPath?{items:[fixed],note:'원본 기록'}:selected;
  });
  h.click({evTab:'cohorts'});
  await tick();
  assert.match(h.root.innerHTML,/자동 고정/);
  h.click({evCohort:fixed.id});
  await tick();
  for(const expected of ['검토','검증','보류','17건','23건','실행 기록 &lt;누락&gt;','12:20:00 KST',fixed.digest,'원본 &lt;script&gt; 점검'])
    assert.ok(h.root.innerHTML.includes(expected),expected);
  assert.doesNotMatch(h.root.innerHTML,/<img|<script>/);
  assert.deepEqual(paths,[comparisonPath,comparisonPath+'?id='+fixed.id]);
  h.click({evCohort:fixed.id});
  h.view.reset();
  await tick();
  assert.equal(h.root.innerHTML,'');
});

test('기간 고정은 날짜와 시장을 확인한 뒤 한 번만 요청하고 오류 시 자동 재전송하지 않는다',async()=>{
  const calls:unknown[]=[];
  const h=browser(async(path,body)=>{
    assert.equal(path,comparisonPath);
    if(!body)return {items:[],note:''};
    calls.push(body);
    if(calls.length===1)throw {status:400,message:'거래 종료를 확인하세요.'};
    return {...selected,cohort:{...fixed,kind:'manual'}};
  },true,'paper');
  h.click({evTab:'cohorts'});
  await tick();
  const freeze={evFreeze:''};
  for(const bad of [{from:'2026-11-05'},{market:''},{to:'2026-11-31'},{from:''},{from:'2024-10-01'}])
    assert.ok(await h.submit({...interval,...bad},freeze));
  assert.equal(calls.length,0);
  assert.match(await h.submit(interval,freeze),/거래 종료/);
  assert.equal(calls.length,1);
  await Promise.all([h.submit(interval,freeze),h.submit(interval,freeze)]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[interval,interval]);
  assert.match(h.root.innerHTML,/수동 고정/);
  assert.match(h.root.innerHTML,/17건/);
});

test('종료일이나 집단 식별자가 요청과 다른 응답은 해당 기간 결과로 표시하지 않는다',async()=>{
  const h=browser(async(path,body)=>path===comparisonPath&&!body?{items:[fixed],note:''}:selected);
  h.click({evTab:'cohorts'});
  await tick();
  h.click({evCohort:'569dcf18-7a92-4bc8-8ba7-45cba39ed600'});
  await tick();
  assert.doesNotMatch(h.root.innerHTML,/17건/);
  assert.match(h.root.innerHTML,/집단이 일치하지 않습니다/);
  h.click({evCohort:''});
  await tick();
  const message=await h.submit({...interval,to:'2026-11-05'},{evFreeze:''});
  assert.match(message,/집단이 일치하지 않습니다/);
  assert.doesNotMatch(h.root.innerHTML,/17건/);
});

const performance={
  digest:'a1'.repeat(32),asOf:'2026-11-27T14:00:00Z',
  groups:[
    {kind:'sell',horizon:5,total:12,stockCount:11,paired:10,stockPct:-4,relativePct:-5.25},
    {kind:'hold',horizon:5,total:3,stockCount:1,paired:0,stockPct:0,relativePct:null},
    {kind:'unselected',horizon:5,total:3,stockCount:0,paired:0,stockPct:null,relativePct:null},
    {kind:'sell',horizon:1,total:12,stockCount:11,paired:11,stockPct:7,relativePct:8},
    {kind:'sell',horizon:20,total:12,stockCount:0,paired:0,stockPct:null,relativePct:null}
  ],
  rows:Array.from({length:12},(_,i)=>({
    day:interval.from,marker:'plan-US-2026-11-02',kind:'sell',symbol:'SYM'+i,ref:'S'+(i+1),benchmark:'SP500',
    levels:[
      {horizon:1,day:'2026-11-02',stockPct:7,benchmarkPct:-1,relativePct:8,reason:null},
      {horizon:5,day:'2026-11-06',stockPct:-4,benchmarkPct:1.25,relativePct:-5.25,reason:null},
      {horizon:20,day:null,stockPct:null,benchmarkPct:null,relativePct:null,reason:'종가 <대기>'}
    ]
  })),
  marketHolds:[{day:interval.from,marker:'plan-US-2026-11-02',side:'buy',reason:'시장 위험 <script>'}],
};

test('장기 비교는 매도 부호와 종목·지수의 각각 유효한 표본 수를 유지한다',async()=>{
  const h=browser(async()=>({...selected,performance}));
  h.click({evCohort:fixed.id});
  await tick();
  for(const value of ['-4.00%','-5.25%p','11/12','10/12','종목 보류','미선정','시장 보류','S&amp;P 500','23:00:00 KST',performance.digest])
    assert.ok(h.root.innerHTML.includes(value),value);
  assert.doesNotMatch(h.root.innerHTML,/\+5\.25%p|SYM11|<script>|NaN/);
});

test('시점·페이지·시장 보류 전환은 같은 고정 자료만 사용하고 미확정 수익률을 0으로 만들지 않는다',async()=>{
  let calls=0;
  const h=browser(async()=>{calls++;return {...selected,performance};});
  h.click({evCohort:fixed.id});
  await tick();
  h.click({evComparePage:'1'});
  assert.match(h.comparison.innerHTML,/SYM11/);
  h.click({evCompareH:'1'});
  assert.match(h.comparison.innerHTML,/\+8\.00%p/);
  h.click({evCompareH:'20'});
  assert.match(h.comparison.innerHTML,/종가 &lt;대기&gt;/);
  assert.doesNotMatch(h.comparison.innerHTML,/0\.00%/);
  h.click({evCompareList:'market'});
  assert.match(h.comparison.innerHTML,/시장 위험 &lt;script&gt;/);
  assert.match(h.comparison.innerHTML,/매수/);
  assert.doesNotMatch(h.comparison.innerHTML,/SYM11|<script>/);
  assert.equal(calls,1);
});

const breakdowns=[
  ...['model','prompt','strategy'].flatMap(axis=>['review','holdout','pending'].map((split,i)=>({
    axis,split,label:axis+' <'+split+'>',key:axis+'-'+split,sessions:i+2,groups:performance.groups
  }))),
  ...Array.from({length:4},(_,n)=>({axis:'model',split:'review',label:'같은 모델',key:'revision-'+n,sessions:1,groups:performance.groups}))
];
test('모델·프롬프트·전략별 표본은 시간순 검토·검증·구분 보류를 섞지 않고 같은 시점 선택을 유지한다',async()=>{
  let calls=0;
  const h=browser(async()=>{calls++;return {...selected,performance:{...performance,breakdowns}};});
  h.click({evCohort:fixed.id});
  await tick();
  assert.match(h.root.innerHTML,/모델/);
  h.click({evCompareAxis:'model'});
  const html=()=>h.comparison.innerHTML;
  for(const word of ['model &lt;review&gt;','-5.25%p','11/12','10/12','관찰','2회','검토','검증','구분 보류'])
    assert.ok(html().includes(word),word);
  assert.doesNotMatch(html(),/model &lt;holdout|model &lt;pending|revision-3/);
  h.click({evCompareSetPage:'1'});
  assert.match(html(),/revision-3/);
  h.click({evCompareSplit:'holdout'});
  h.click({evCompareH:'1'});
  h.click({evCompareAxis:'prompt'});
  assert.match(html(),/prompt &lt;holdout&gt;/);
  assert.match(html(),/\+8\.00%p/);
  assert.doesNotMatch(html(),/prompt &lt;review|-5\.25%p/);
  h.click({evCompareAxis:'strategy'});
  h.click({evCompareSplit:'pending'});
  assert.match(html(),/strategy &lt;pending&gt;/);
  assert.doesNotMatch(html(),/<pending>|strategy &lt;holdout/);
  assert.equal(calls,1);
});

test('검증 표본이 없으면 검토 표본으로 대체하지 않는다',async()=>{
  const h=browser(async()=>({...selected,performance:{...performance,breakdowns:breakdowns.slice(0,1)}}));
  h.click({evCohort:fixed.id});
  await tick();
  h.click({evCompareAxis:'model'});
  h.click({evCompareSplit:'holdout'});
  assert.match(h.comparison.innerHTML,/검증 표본이 없습니다/);
  assert.doesNotMatch(h.comparison.innerHTML,/model &lt;review|11\/12/);
});

const priorRevision={digest:'b5'.repeat(32),asOf:'2026-11-19T03:10:00Z'};
const current={...selected,performance,revisions:[priorRevision]};
const past={...current,performance:{...performance,...priorRevision,rows:[],groups:[],marketHolds:[]}};
const revisionForm={evRevision:''};

test('이전 성과판을 지문으로 다시 읽고 현재로 돌아가도 기간을 다시 고정하지 않는다',async()=>{
  const calls:string[]=[];
  const h=browser(async(path,body)=>{
    assert.equal(body,undefined);
    calls.push(path);
    return path.includes('&revision=')?past:current;
  });
  h.click({evCohort:fixed.id});
  await tick();
  assert.match(h.root.innerHTML,/이전 성과판/);
  assert.match(h.root.innerHTML,/12:10:00 KST/);
  await h.submit({revision:priorRevision.digest},revisionForm);
  assert.ok(h.root.innerHTML.includes(fixed.digest));
  assert.ok(h.root.innerHTML.includes(priorRevision.digest));
  assert.match(h.root.innerHTML,/저장된 성과판/);
  assert.doesNotMatch(h.root.innerHTML,/SYM0/);
  h.click({evCohort:fixed.id});
  await tick();
  assert.match(h.root.innerHTML,/SYM0/);
  const detail=comparisonPath+'?id='+fixed.id;
  assert.deepEqual(calls,[detail,detail+'&revision='+priorRevision.digest,detail]);
});

test('이전 성과판 거절·누락·지문 불일치 시 현재 성과나 다른 시점을 대신 보여주지 않는다',async()=>{
  for(const result of [current,{...past,performance:null},{status:409,message:'원본 이용 철회'},{status:403,message:'조회 불가'}]){
    let calls=0;
    const h=browser(async()=>{
      if(!calls++)return current;
      if('status' in result)throw result;
      return result;
    });
    h.click({evCohort:fixed.id});
    await tick();
    assert.ok(await h.submit({revision:fixed.digest},revisionForm));
    assert.equal(calls,1);
    await h.submit({revision:priorRevision.digest},revisionForm);
    assert.match(h.root.innerHTML,/role="alert"/);
    assert.match(h.root.innerHTML,/이전 성과판/);
    assert.doesNotMatch(h.root.innerHTML,/SYM0|11\/12/);
    assert.equal(calls,2);
  }
});

test('저장한 판본이 없으면 경고를 표시하고 현재 조회 결과는 보존한다',async()=>{
  const h=browser(async()=>({...current,revisions:[]}));
  h.click({evCohort:fixed.id});
  await tick();
  assert.match(h.root.innerHTML,/저장된 성과판이 없습니다/);
  assert.match(h.root.innerHTML,/SYM0/);
  assert.doesNotMatch(h.root.innerHTML,/data-ev-revision/);
});

const graphPath='/api/ai/quality/graph';
const anchor='decision:plan-US-2026-11-02:';
const claim=(ref:string,text:string,asOf=performance.asOf)=>({
  status:'ready',market:'US',day:interval.from,asOf,preview:false,
  claims:[{group:'then',text,factIds:['F1']},{group:'outcome',text:'성과판 확인',factIds:['F2']}],
  facts:[{id:'F1',field:'decision',subject:ref==='market-buy'?'시장 매수':'SYM0',knownAt:interval.from+'T12:30:00Z',
    path:['plan-US-2026-11-02',anchor+ref]},
    {id:'F2',field:'comparison',subject:ref==='market-buy'?'시장 매수':'SYM0',knownAt:asOf,path:[anchor+ref,'cohort:'+fixed.id,'result:'+
      (asOf===priorRevision.asOf?priorRevision.digest:performance.digest)]}]
});
test('종목과 시장 보류는 선택한 성과판 시각의 판단 한 건을 모델·임베딩 없이 조회한다',async()=>{
  const posted:Record<string,unknown>[]=[];
  const h=browser(async(path,body)=>{
    if(path!==graphPath)return path.includes('&revision=')?{...current,performance:{...performance,...priorRevision}}:current;
    posted.push(body as Record<string,unknown>);
    return claim(posted.length===1?'S1':'market-buy','원본 근거 <script>',priorRevision.asOf);
  });
  h.click({evCohort:fixed.id});
  await tick();
  await h.submit({revision:priorRevision.digest},revisionForm);
  assert.match(h.root.innerHTML,/판단 근거/);
  h.click({evEvidence:'0'});
  await tick();
  assert.match(h.proof.innerHTML,/원본 근거 &lt;script&gt;/);
  assert.ok(h.proof.innerHTML.includes(anchor+'S1'));
  h.click({evCompareList:'market'});
  h.click({evEvidence:'0'});
  await tick();
  assert.ok(h.proof.innerHTML.includes(anchor+'market-buy'));
  assert.equal(posted.length,2);
  for(const [i,d] of posted.entries()){
    assert.match(String(d.requestId),/^[a-zA-Z0-9_-]{12,80}$/);
    assert.equal(d.market,'US');
    assert.equal(d.day,interval.from);
    assert.equal(d.asOf,priorRevision.asOf);
    assert.equal(d.comparisonId,fixed.id);
    assert.equal(d.comparisonDigest,priorRevision.digest);
    assert.equal(d.useModel,false);
    assert.equal(d.semantic,false);
    assert.match(String(d.question),/판단 근거와 장기 성과, 체결 결과/);
    assert.deepEqual(String(d.question).match(/decision:[A-Za-z0-9:-]+/g),[anchor+(i?'market-buy':'S1')]);
  }
  assert.notEqual(posted[0].requestId,posted[1].requestId);
});

test('다른 판단·시각의 근거와 원본 철회, 최신 화면보다 늦게 온 응답을 차단한다',async()=>{
  const slow=Promise.withResolvers<unknown>();
  const wrong=claim('S1','다른 성과판');
  wrong.facts[1].path[2]='result:'+priorRevision.digest;
  const stock=claim('S1','다른 종목');
  stock.facts[0].subject='SYM1';
  const results=[claim('S2','다른 판단'),claim('S1','과거 시점',priorRevision.asOf),
    wrong,stock,{status:'denied',reason:'열람 권한 철회'},slow.promise,claim('S1','오너 이탈')];
  const h=browser(async path=>path===graphPath?results.shift():current);
  h.click({evCohort:fixed.id});
  await tick();
  for(let n=0;n<5;n++){
    h.click({evEvidence:'0'});
    await tick();
    assert.doesNotMatch(h.proof.innerHTML,/다른 판단|과거 시점|다른 성과판|다른 종목/);
    assert.match(h.proof.innerHTML,/일치하지|열람 권한 철회/);
  }
  h.click({evEvidence:'0'});
  h.click({evCompareH:'1'});
  slow.resolve(claim('S1','늦은 응답'));
  await tick();
  assert.doesNotMatch(h.proof.innerHTML,/늦은 응답/);
  h.click({evEvidence:'0'});
  h.snapshot.canManageStrategy=false;
  await tick();
  assert.doesNotMatch(h.proof.innerHTML,/오너 이탈/);
  h.click({evEvidence:'0'});
  assert.equal(results.length,0);
});
