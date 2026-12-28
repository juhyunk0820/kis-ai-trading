import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const web=(name:string)=>readFileSync(new URL('../web/'+name,import.meta.url),'utf8');
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('주요 지수는 같은 거래일의 서로 다른 관측만 연결하고 재로그인 때 그래프와 캐시를 지운다',()=>{
  const tape={_tapeKeys:'KR:KOSPI',_run:'old'};
  const detail={_markup:'old',open:true};
  const view=runInNewContext(web('tape.js')+'\ntapeView',{
    byId:(key:string)=>key==='tape'?tape:detail,
    document:{addEventListener(){}},matchMedia:()=>({matches:false}),
    esc:String,fmt:String,percent:String,clock:String,note:String,
  });
  const draw=(day:string,time:string,price=3000)=>view.indices({items:[
    {kind:'stock',market:'KR',symbol:'005930',name:'종목'},
    {kind:'index',market:'KR',symbol:'KOSPI',name:'코스피',sourceDay:day,sourceTime:day+'T'+time+':00Z',price},
  ]});
  assert.doesNotMatch(draw('2026-12-28','00:10'),/polyline|종목/);
  assert.doesNotMatch(draw('2026-12-28','00:10'),/polyline/);
  assert.doesNotMatch(draw('2026-12-28','00:09'),/polyline/);
  assert.match(draw('2026-12-28','00:11',3001),/최근 2건/);
  assert.doesNotMatch(draw('2026-12-29','00:00'),/polyline/);
  view.reset();
  assert.deepEqual(tape,{_tapeKeys:'',_run:''});
  assert.deepEqual(detail,{_markup:'',open:false});
  assert.doesNotMatch(draw('2026-12-29','00:01'),/polyline/);
});

test('종목 변경, 검색 수정, 로그아웃 뒤에 이전 응답이 선택과 설명을 바꾸지 않는다',async()=>{
  const nodes=new Map<string,ReturnType<typeof node>>();
  const listeners:Record<string,(e:unknown)=>Promise<void>>={};
  function node(){
    return {innerHTML:'',textContent:'',dataset:{},children:[],querySelector(){return {remove(){}};},
      scrollIntoView(){},replaceChildren(){this.innerHTML='';}};
  }
  function byId(key:string){
    if(!nodes.has(key))nodes.set(key,node());
    return nodes.get(key)!;
  }
  const doc={getElementById:byId,createElement:node,addEventListener(k:string,f:typeof listeners[string]){listeners[k]=f;}};
  const late=Promise.withResolvers<unknown>(), search=Promise.withResolvers<unknown>(), overview=Promise.withResolvers<unknown>();
  const changes:unknown[][]=[];
  const snapshot={mode:'fixture',holdings:[],quotes:[],candidates:[]};
  const request=async (path:string)=>{
    if(path.includes('overview/KR'))return overview.promise;
    if(path.includes('?q='))return search.promise;
    if(path.includes('005930'))return late.promise;
    if(path.endsWith('?history=0'))return {market:'US',symbol:'AAPL',name:'Apple',quote:{quality:'지연',price:3,asOf:'2026-12-14T10:00:00Z'}};
    return {};
  };
  const view=runInNewContext(web('market.js')+'\nmarketView',{
    document:doc,window:{addEventListener(){}},page:'markets',snapshot,request,byId,URL,
    esc:String,fmt:String,clock:String,marketName:String,note:String,row:String,panel:String,
    overviewView:{markup:(x:{data?:string})=>x?.data??'',paint(){}},
    priceChart:{intervals:{},create:()=>({active(){},dispose(){},interval:()=>'1d'})},
    stockChart:{watchBook:()=>({dispose(){},active(){}})},
    unified:{instrument:(...args:unknown[])=>changes.push(args)}
  });
  view.show('KR','005930');
  view.show('US','AAPL');
  await tick();
  late.resolve({name:'이전 종목',notice:'이전 종목'});
  await tick();
  assert.equal(byId('marketStockTitle').textContent,'Apple');
  assert.match(byId('marketStockSummary').innerHTML,/수신 2026/);
  assert.doesNotMatch(byId('marketStockSummary').innerHTML,/시세 기준/);
  assert.doesNotMatch(byId('marketHealth').innerHTML+byId('marketSources').innerHTML,/이전 종목/);
  const input=(value:string)=>listeners.input({target:{id:'marketTerm',value}});
  input('Apple');
  const wait=listeners.submit({target:{id:'marketSearch'},preventDefault(){}});
  input('Microsoft');
  search.resolve({items:[{symbol:'AAPL'}]});
  await wait;
  assert.equal(byId('marketMessage').textContent,'');
  assert.deepEqual(changes,[['KR','005930'],['US','AAPL'],['US',null]]);
  assert.equal(view.focus(),null);
  view.reset();
  overview.resolve('이전 세션');
  await tick();
  view.draw(byId('data'),snapshot);
  assert.doesNotMatch(byId('marketOverview').innerHTML,/이전 세션/);
});

test('봉 교체와 차트 해제 후에 이전 요청 실패가 새 차트를 덮지 않는다',async()=>{
  const pending=Promise.withResolvers<unknown>(), refresh=Promise.withResolvers<unknown>();
  const statuses:{interval:string;count:number;error:string}[]=[];
  const noop=()=>{};
  function element(){
    return Object.assign(new EventTarget(),{setAttribute:noop,replaceChildren:noop,append:noop,
       classList:{add:noop,remove:noop},clientWidth:720});
  }
  const ts={getVisibleLogicalRange:()=>null,subscribeVisibleLogicalRangeChange:noop,options:()=>({rightOffset:5}),setVisibleLogicalRange:noop};
  const chart={panes:()=>[],timeScale:()=>ts,applyOptions:noop,clearCrosshairPosition:noop,
    subscribeCrosshairMove:noop,remove:noop,addSeries:()=>({setData:noop,priceScale:()=>({applyOptions:noop})})};
  const api=runInNewContext(web('price-chart.js')+'\npriceChart',{
    document:{createElement:element},AbortController,ResizeObserver:class {observe(){} disconnect(){}},
    window:{LightweightCharts:{createChart:()=>chart,ColorType:{},CrosshairMode:{},LineStyle:{}}},
    clearTimeout,setTimeout:noop
  });
  const view=api.create(element(),{market:'US',symbol:'AAPL',
    load:(interval:string)=>interval==='1d'?pending.promise:interval==='5m'?refresh.promise:
      {interval,market:'US',symbol:'AAPL',bars:[{at:'2026-12-14T15:30:00Z',close:5}]},
    onStatus:(s:typeof statuses[number])=>statuses.push(s)});
  await view.select('15m');
  pending.reject(Error('old daily'));
  await tick();
  assert.equal(statuses.at(-1)?.count,1);
  assert.equal(statuses.at(-1)?.interval,'15m');
  assert.equal(statuses.at(-1)?.error,'');
  const later=view.select('5m');
  assert.equal(statuses.at(-1)?.count,0);
  const count=statuses.length;
  view.dispose();
  refresh.reject(Error('after disposal'));
  await later;
  assert.equal(statuses.length,count);
});
