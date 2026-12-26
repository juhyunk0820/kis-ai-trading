import assert from 'node:assert/strict';
import test from 'node:test';
import { bookSnapshot,readBook } from '../src/market-detail.ts';
import { dartFilings,dartMetrics,dartStatements,issuerSources,secMetrics } from '../src/market-detail-sources.ts';

test('KIS books keep actual levels, absent prices and unknown quantities distinct', () => {
  const kr=readBook('KR',{output1:{askp1:'70500',askp_rsqn1:'14',askp2:'0',bidp1:'70400',bidp_rsqn1:'0',bidp3:'70300'}});
  assert.deepEqual(kr.asks,[{level:1,price:70500,quantity:14}]);
  assert.deepEqual(kr.bids,[{level:1,price:70400,quantity:0},{level:3,price:70300,quantity:null}]);
  const us=readBook('US',{output1:{rsym:'DNASAAPL'},output2:[{pbid1:'201.45',vbid1:'9',pask1:'202.10',vask1:'-1'}]});
  assert.deepEqual(us,{asks:[{level:1,price:202.1,quantity:null}],bids:[{level:1,price:201.45,quantity:9}]});
});
test('US paper book uses the first real bid and ask, distinguishes missing prices, and rejects another symbol',async()=>{
  const item={market:'US',symbol:'AAPL',name:'Apple',exchange:'NASD'} as const;
  const output1={rsym:'DNASAAPL',dymd:'20261224',dhms:'125959'};
  const levels={code:'AAPL',pbid1:'1.10',pask1:'1.12',vask1:'4',vbid1:'0',pbid2:'1.08'};
  let count=0;
  const call=(fields:Record<string,string>,header=output1)=>bookSnapshot(item,{mode:'paper',request:async(path,tr,args)=>{
    assert.equal(path,'/uapi/overseas-price/v1/quotations/inquire-asking-price');
    assert.equal(tr,'HHDFS76200100');
    assert.deepEqual(args,{AUTH:'',EXCD:'NAS',SYMB:'AAPL'});
    count++;
    return {body:{output1:header,output2:[fields]},more:false};
  }});
  const book=await call(levels);
  assert.equal(count,1);
  assert.deepEqual(book.bids,[{level:1,price:1.1,quantity:0}]);
  assert.match(book.notice??'',/미국 1호가.*2026-12-24 12:59:59.*지연/);
  assert.match((await call(levels,{...output1,dhms:'250000'})).notice??'',/원본 시각 미제공/);
  assert.equal((await call({...levels,code:'MSFT'})).asOf,null);
  assert.equal((await call(levels,{...output1,rsym:'DNASMSFT'})).asOf,null);
  assert.equal((await call({...levels,pbid1:'0',pask1:''})).asOf,null);
});
test('company filing links retain only official report IDs and numeric DART section coordinates', () => {
  const id='20261201000001';
  const html='<a href="/dsaf001/main.do?rcpNo='+id+'" id="a"><span>분기보고서</span> (2026.09)</a>'+
    '<a href="https://example.org/dsaf001/main.do?rcpNo='+id+'">unrelated</a>';
  const records=dartFilings(html);
  assert.deepEqual(records,[{title:'분기보고서 (2026.09)',date:'2026-12-01',url:'https://dart.fss.or.kr/dsaf001/main.do?rcpNo='+id}]);
  const block="var node2 = {};\n"+Object.entries({text:'2-1. 연결 재무상태표',rcpNo:id,dcmNo:'9',eleId:'7',offset:'32',length:'987',dtd:'dart4.xsd'})
    .map(([key,value])=>"node2['"+key+"'] = "+JSON.stringify(value)+";").join('\n');
  const sections=dartStatements(block,records[0]);
  assert.equal(sections.length,1);
  assert.equal(sections[0].title,'연결 재무상태표');
  assert.equal(new URL(sections[0].url).searchParams.get('offset'),'32');
  assert.deepEqual(dartStatements(block.replace(id,'20251201000001'),records[0]),[]);
  assert.deepEqual(dartStatements(block.replace('dart4.xsd','../../outside'),records[0]),[]);
});
test('balance sheet displays original units and period, excludes ambiguous cells and absent data', () => {
  const html='<td>제 3분기말 2026.09.30 현재</td><td>(단위 : 백만원)</td>'+
    '<tr><td>  자산 총계</td><td>10,200</td><td>8,100</td></tr>'+
    '<tr><td>부채총계</td><td>-</td><td>6,000</td></tr>';
  assert.deepEqual(dartMetrics(html),{period:'2026-09-30',unit:'백만원',metrics:[{label:'자산총계',value:'10,200'}]});
  assert.equal(dartMetrics(html.replace('백만원','기타')).metrics.length,0);
  assert.equal(dartMetrics(html.replace('현재','')).metrics.length,0);
});
test('SEC XBRL comparison keeps only a single USD balance-sheet period', () => {
  function units(end:string,val:number) {return {units:{USD:[{end,val,form:'10-Q',filed:'2026-10-30'}]}};}
  assert.deepEqual(secMetrics({'us-gaap':{Assets:units('2026-09-30',100),Liabilities:units('2026-06-30',60),StockholdersEquity:units('2026-09-30',41)}}),
    {period:'2026-09-30',unit:'USD',metrics:[{label:'자산총계',value:'100'},{label:'자본총계',value:'41'}]});
});
test('fixture sources return public issuer-specific original links and zero invented disclosures',async()=>{
  for(const [market,symbol] of [['KR','005930'],['US','AAPL']] as const) {
    const out=await issuerSources({market,symbol,name:symbol,exchange:market==='KR'?'KRX':'NASD'},true);
    assert.match(out.notice??'',/합성/); assert.equal(out.filings.length,0);assert.equal(out.metrics.length,0);
    assert.ok(out.links.every(x=>x.url.includes(symbol)));
  }
});
