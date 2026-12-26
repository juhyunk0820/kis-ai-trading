import test from 'node:test';
import assert from 'node:assert/strict';
import {barStart,chartParams,groupBars,minutePageEnds,ohlcBar} from '../src/chart.ts';
import {exchangeStamp,kisChartPage,parseChartRows,type Bar} from '../src/kis/chart.ts';
import {bookSubscription,parseBooks,requestStreamBook,demandedBooks} from '../src/kis/book-stream.ts';
import {KisHttp} from '../src/kis/http.ts';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';

const kr={market:'KR',symbol:'005930',name:'삼성전자',exchange:'KOSPI'} as const;
const us={market:'US',symbol:'AAPL',name:'Apple',exchange:'NASD'} as const;
const day=new Date('2026-12-04T03:25:00.000Z');
test('PostgreSQL and 30-row KIS pages fill the session progressively and reuse source minutes', {
  skip:!process.env.TEST_EXTERNAL_DATABASE_URL,
},async()=>{
  const connection=new URL(process.env.TEST_EXTERNAL_DATABASE_URL!);
  const pool=new pg.Pool({connectionString:connection.href});
  const schema='test_chart_'+randomUUID().replaceAll('-','');
  try {
    await pool.query('CREATE SCHEMA '+schema);
    connection.searchParams.set('options','-c search_path='+schema);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./support/chart-history.mjs',import.meta.url)),schema],{
      encoding:'utf8',timeout:20_000,env:{...process.env,DATABASE_URL:connection.href,APP_MODE:'paper'},
    });
    assert.equal(result.status,0,result.stderr || result.error?.message);
  } finally {await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await pool.end();}
});
test('domestic minute chart intervals reuse historical page ends and stop at the regular open',()=>{
  const m=60_000,open=Date.parse('2026-12-04T00:00Z'),end=open+390*m;
  const pages=(unit:'1m'|'5m'|'15m'|'1h',at=end)=>minutePageEnds(open,at,unit).map(t=>(t-open)/m);
  assert.deepEqual(pages('1m'),[390,360,330]);
  assert.deepEqual(pages('5m'),pages('15m'));
  assert.deepEqual(pages('5m'),pages('1h'));
  assert.equal(pages('5m').at(-1),0);
  assert.deepEqual(pages('5m',open+13*m),[13]);
  assert.deepEqual(pages('5m',open+57*m),[57,30,0]);
});
test('chart parameters and exchange-local bucketing have exclusive ISO cursors',()=>{
  assert.deepEqual(chartParams(new URLSearchParams()),{unit:'1d',before:null});
  assert.throws(()=>chartParams(new URLSearchParams('interval=2m')));
  assert.throws(()=>chartParams(new URLSearchParams('before=2026-02-30T00:00:00.000Z')));
  assert.equal(barStart('2026-11-01T00:00:00.000Z','1w','KR'),'2026-10-26T00:00:00.000Z');
  assert.equal(barStart('2026-12-04T14:37:00.000Z','1h','US'),'2026-12-04T14:30:00.000Z');
  assert.equal(exchangeStamp('US',new Date('2026-06-03T13:30Z')).slice(8),'093000');
  assert.equal(exchangeStamp('US',new Date('2026-12-03T14:30Z')).slice(8),'093000');
});
test('provider OHLC preserves extrema, absent fields stay unknown and page-boundary partial candles are excluded',()=>{
  const t=(m:number)=>'2026-12-04T03:'+String(m).padStart(2,'0')+':00.000Z';
  const sample=(n:number):Bar=>({at:t(n),open:n+31,high:n+35,low:n+30,close:n+32,volume:15});
  const bars=[sample(3),sample(4),sample(5),sample(6),sample(10)];
  assert.deepEqual(groupBars(bars,'1m','5m','KR',true),[
    {at:t(5),open:36,high:41,low:35,close:38,volume:30},{...sample(10),at:t(10)},
  ]);
  assert.equal(parseChartRows([{xymd:'20261204',clos:'3'}],'US',false)[0].open,null);
  assert.equal(parseChartRows([{stck_bsop_date:'20261204',stck_cntg_hour:'153000',stck_prpr:'83200',
    stck_oprc:'83000',stck_hgpr:'83400',stck_lwpr:'82900',cntg_vol:'12'}],'KR',true)[0].at,'2026-12-04T06:30:00.000Z');
  assert.equal(parseChartRows([{xymd:'20261203',kymd:'20261204',khms:'053000',last:'120',open:'121',
    high:'120',low:'118',evol:'1'}],'US',true)[0].high,null);
});
test('KIS paper minute requests use KR same-day and US venue-specific TRs with no synthetic fill',async()=>{
  const calls:{path:string; tr:string; args:Record<string,string>}[]=[];
  const http={mode:'paper' as const,request:async(path:string,tr:string,args:Record<string,string>)=>{
    calls.push({path,tr,args}); return {body:{output2:[]},more:false};
  }};
  await kisChartPage(http,kr,'15m',day,true);
  assert.equal(calls[0].tr,'FHKST03010200');
  assert.equal(calls[0].args.FID_INPUT_HOUR_1,'122500');
  await kisChartPage(http,us,'1m',day,true);
  assert.equal(calls[1].tr,'HHDFS76950200');
  assert.deepEqual(calls[1].args,{AUTH:'',EXCD:'NAS',SYMB:'AAPL',NMIN:'1',PINC:'1',NEXT:'',NREC:'120',FILL:'',KEYB:''});
  await kisChartPage(http,kr,'1y',day,true);assert.equal(calls[2].args.FID_PERIOD_DIV_CODE,'Y');
  assert.equal((await kisChartPage(http,us,'1y',day,true)).unit,'1mo');
  assert.equal(calls[3].args.GUBN,'2');
  await kisChartPage({...http,mode:'live'},us,'5m',new Date('2026-12-03T15:30:00Z'),false);
  assert.equal(calls[4].args.KEYB,'20261203103000');assert.equal(calls[4].args.NEXT,'1');
});
test('US KST minute timestamps agree with New York across midnight, DST and early closing sessions',async()=>{
  const winter={xymd:'20261224',xhms:'165900',kymd:'20261225',khms:'065900',open:'72',high:'78',low:'70',last:'77',evol:'12'};
  const summer={...winter,xymd:'20260603',xhms:'165900',kymd:'20260604',khms:'055900'};
  const bars=parseChartRows([winter,summer,{...summer,khms:'065900'},{...winter,khms:'070000',xymd:'20261225'},
    {...winter,khms:'070000',xhms:'179900'}],'US',true);
  assert.deepEqual(bars.map(b=>b.at),['2026-06-03T20:59:00.000Z','2026-12-24T21:59:00.000Z']);
  for(const rsym of ['DNASMSFT','DNYSAAPL']){
    const http={mode:'paper' as const,request:async()=>({body:{output1:{rsym},output2:[winter]},more:false})};
    await assert.rejects(kisChartPage(http,us,'1m',day,true),/종목 또는 거래소/);
  }
});
test('order-book stream reads KRX/US ladders and expires only the requesting client’s market interest',()=>{
  const fields=new Array<string>(59).fill('0');fields[0]=kr.symbol;
  fields[3]='102';fields[13]='101';fields[23]='42';fields[33]='7';
  fields[1]='090004';
  const [k]=parseBooks('0|H0STASP0|001|'+fields.join('^'),'2026-12-04T00:00:04.500Z');
  assert.deepEqual(k.book.asks,[{level:1,price:102,quantity:42}]);assert.equal(k.book.bids[0].quantity,7);
  const usa=new Array<string>(71).fill('0');usa[1]='AAPL';usa[11]='199';usa[12]='200';usa[13]='15';usa[14]='11';
  usa[0]='DNASAAPL';usa[5]='20261204';usa[6]='000004';
  assert.equal(parseBooks('0|HDFSASP0|001|'+usa.join('^'),'2026-12-03T15:00:05Z')[0].book.bids[0].price,199);
  assert.equal(bookSubscription(us).tr_key,'DNASAAPL');
  const client=new KisHttp('paper',{appKey:'x',appSecret:'x',account:'11111111',product:'01'});
  assert.equal(requestStreamBook(client,us,1),null);assert.equal(demandedBooks(client,1).size,1);
  requestStreamBook(client,kr,1);assert.equal(demandedBooks(client,2).size,2);assert.equal(demandedBooks(client,21_000).size,0);
});

test('저장된 일봉 시가·고가·저가는 종가와 모순되지 않을 때만 사용',() => {
  const at='2026-12-02T00:00:00.000Z';
  assert.deepEqual(ohlcBar({at,open:100,high:110,low:95,close:105,volume:10}),{at,open:100,high:110,low:95,close:105,volume:10});
  assert.deepEqual(ohlcBar({at,open:100,high:104,low:95,close:105,volume:10}),{at,open:null,high:null,low:null,close:105,volume:10});
  assert.deepEqual(ohlcBar({at,open:null,high:110,low:95,close:105,volume:null}),{at,open:null,high:null,low:null,close:105,volume:null});
});
