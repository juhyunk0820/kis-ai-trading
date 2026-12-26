import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {KisClient} from '../src/kis/client.ts';
import {parseTrades} from '../src/kis/stream.ts';
import {loadUniverse,parseMaster,parseSectorCodes} from '../src/kis/universe.ts';
import {assetAllocation} from '../src/asset-allocation.ts';

const fixture = {appKey:'fixture',appSecret:'fixture',account:'00000000',product:'01'};
function replay(handler:(url: URL, init: RequestInit) => Response) {
  return (async (input,init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth2/tokenP') return Response.json({access_token:'fake',expires_in:86400});
    return handler(url,init);
  }) as typeof fetch;
}
const ok = (fields: object, tr_cont = '') => Response.json({rt_cd:'0',...fields},{headers:{tr_cont}});

test('모의 KR/미국 시세 구분과 거래소 매핑, 종목 이력 및 지수 원천값',async () => {
  const client = new KisClient('paper',fixture,{intervalMs:0,fetch:replay((url,init) => {
    assert.equal(url.port,'29443');
    const id = new Headers(init.headers).get('tr_id');
    if (id === 'FHKST01010100') return ok({output:{stck_prpr:'33200'}});
    if (id === 'HHDFS00000300') {
      assert.equal(url.searchParams.get('EXCD'),'NYS'); return ok({output:{last:'223.10'}});
    }
    if (id === 'FHKST03030100') {
      assert.equal(url.searchParams.get('FID_INPUT_ISCD'),'.DJI');
      return ok({output1:{ovrs_nmix_prpr:'48000',prdy_ctrt:'0.56'},output2:[{stck_bsop_date:'20261202'}]});
    }
    assert.equal(id,'HHDFS76240000');
    return ok({output2:[{xymd:'20261202',open:'233',high:'236',low:'232.5',clos:'235',tvol:'1234'},{xymd:'20261201',clos:'234',tvol:'1000',open:'0'}]});
  })});
  assert.equal((await client.quote('KR','005930')).price,33200);
  const us = await client.quote('US','IBM','NYSE');
  assert.equal(us.price,223.1); assert.equal(us.sourceTime,null);
  const days = await client.daily('US','IBM','NYSE','20261202');
  assert.deepEqual(days.map(x=>x.close),[234,235]);
  assert.deepEqual(days.map(x=>[x.open,x.high,x.low]),[[null,null,null],[233,236,232.5]]);
  assert.equal((await client.index('DOW','20261202')).value,48000);
  await assert.rejects(client.quote('US','AAPL','NAS'),/거래소/);
});
test('모의 잔고 다음 페이지 및 미국 거래소 세 곳, 미제공 외화 분리',async () => {
  const exchanges:string[] = [];
  const client = new KisClient('paper',fixture,{intervalMs:0,fetch:replay((url,init) => {
    const id = new Headers(init.headers).get('tr_id');
    if (id === 'VTTC8434R') {
      const next = url.searchParams.get('CTX_AREA_NK100');
      if (!next) return ok({output1:[{pdno:'005930',hldg_qty:'2'}],output2:[{dnca_tot_amt:'2200'}],ctx_area_nk100:' next '},'F');
      assert.equal(next,' next ');
      assert.equal(new Headers(init.headers).get('tr_cont'),'N'); return ok({output1:[],output2:[]},'D');
    }
    if (id === 'VTRP6504R') return ok({output3:{evlu_amt_smtl:'35000',tot_asst_amt:'999999'}});
    assert.equal(id,'VTTS3012R'); const ex = url.searchParams.get('OVRS_EXCG_CD')!;
    exchanges.push(ex);
    return ok({output1:ex !== 'NYSE' ? [] : [{ovrs_pdno:'IBM',ovrs_cblc_qty:'1',ovrs_excg_cd:ex,tr_crcy_cd:'USD'}]});
  })});
  const b = await client.balances();
  assert.deepEqual(exchanges,['NASD','NYSE','AMEX']); assert.deepEqual(b.cash,{KRW:2200,USD:null});
  assert.deepEqual(b.holdings.map(x => x.symbol),['005930','IBM']);
  assert.equal(b.totalNavKrw,null); assert.equal(b.overseasSecuritiesKrw,35000);
});
test('원화로 결제하는 모의 해외주식의 보유수량과 원화 환산 비중',async()=>{
  const client=new KisClient('paper',fixture,{intervalMs:0,fetch:replay((url,init)=>{
    switch(new Headers(init.headers).get('tr_id')){
      case 'VTTC8434R':return ok({output1:[],output2:[{dnca_tot_amt:'10000000'}]});
      case 'VTTS3012R':return ok({output1:url.searchParams.get('OVRS_EXCG_CD')==='NASD'?
        [{ovrs_pdno:'AAPL',ovrs_cblc_qty:'5',ovrs_stck_evlu_amt:'1734.25',ovrs_excg_cd:'NASD',tr_crcy_cd:'USD'},
         {ovrs_pdno:'NVDA',ovrs_cblc_qty:'5',ovrs_stck_evlu_amt:'695.50',ovrs_excg_cd:'NASD',tr_crcy_cd:'USD'}]:[]});
      case 'VTRP6504R':return ok({output2:[{crcy_cd:'USD',frcr_dncl_amt_2:'0',frst_bltn_exrt:'1400'}],
        output3:{evlu_amt_smtl:'3401650',tot_asst_amt:'99999999'}});
      default:throw Error('unexpected path');
    }
  })});
  const b=await client.balances();
  assert.equal(b.totalNavKrw,null);
  const a=assetAllocation({holdings:b.holdings,fx:b.exchangeRateUsdKrw,account_details:{cash:b.cash,overseasSecuritiesKrw:b.overseasSecuritiesKrw}});
  assert.equal(a.scope,'combined');
  assert.equal(a.groups[0].total,13401650);
  const shares=a.groups[0].items.filter(i=>i.kind==='stock');
  assert.deepEqual(shares.map(i=>[i.symbol,i.quantity,i.amount]),[['AAPL',5,2427950],['NVDA',5,973700]]);
  assert.ok(Math.abs(a.groups[0].items.reduce((sum,i)=>sum+i.weightPct!,0)-100)<1e-7);
});
test('계좌 모드와 다른 호스트에는 인증 전에 요청을 차단', async () => {
  let calls = 0;
  const client = new KisClient('paper',fixture,{fetch:async()=>{calls++;throw new Error('fixture transport');}});
  await assert.rejects(client.http.request('https://openapi.koreainvestment.com:9443/uapi/a','TEST',{}),/경로/);
  assert.equal(calls,0);
});
test('실제 계좌 자산비중 표의 마지막 순자산 합계와 USD 예수금',async () => {
  const c = new KisClient('live',fixture,{intervalMs:0,fetch:replay((url,init) => {
    assert.equal(url.port,'9443');
    switch (new Headers(init.headers).get('tr_id')) {
      case 'TTTC8434R': return ok({output1:[],output2:[{dnca_tot_amt:'500'}]});
      case 'TTTS3012R': return ok({output1:[]});
      case 'CTRP6504R': return ok({output2:[{crcy_cd:'USD',frcr_dncl_amt_2:'200',frst_bltn_exrt:'1400'}],output3:{evlu_amt_smtl:'15000'}});
      case 'CTRP6548R': return ok({output1:[...Array.from({length:19},()=>({real_nass_amt:'0'})),{real_nass_amt:'310000'}]});
      default: throw new Error('unexpected path');
    }
  })});
  const b = await c.balances(); assert.equal(b.totalNavKrw,310000); assert.equal(b.cash.USD,200); assert.equal(b.exchangeRateUsdKrw,1400);
});
test('여러 KRX 체결 메시지와 해외 원천 한국시간을 UTC로 변환',() => {
  const a = Array(47).fill('0'); a[0]='005930'; a[1]='090001'; a[2]='32500';a[33]='20261202';
  const b = [...a]; b[2]='32550';
  const q = parseTrades('0|H0STCNT0|002|'+[...a,...b].join('^'),'2026-12-02T00:00:01.001Z');
  assert.deepEqual(q.map(x=>x.price),[32500,32550]); assert.equal(q[0].sourceTime,'2026-12-02T00:00:01.000Z');
  const us = Array(26).fill('0');us[1]='IBM';us[6]='20261203';us[7]='003000';us[11]='225.99';
  us[0]='DNYSIBM';
  assert.equal(parseTrades('0|HDFSCNT0|001|'+us.join('^'),'2026-12-02T15:30:00.005Z')[0].sourceTime,'2026-12-02T15:30:00.000Z');
});
test('공개 마스터 ZIP에서 각 미국 거래소의 보통주만 조회',async () => {
  const instruments = await loadUniverse('US',(async input => {
    const name = String(input).split('/').at(-1)!.slice(0,-4);
    return new Response(Buffer.from(zipSync({[name]:strToU8('US\t22\tNAS\t\tAAAA\t\t\tExample\t2\tUSD\nUS\t22\tNAS\t\tETF\t\t\tETF\t3\tUSD')})));
  }) as typeof fetch);
  assert.deepEqual(instruments.map(x=>x.exchange),['NASD','NYSE','AMEX']); assert.equal(instruments.length,3);
});
test('KOSPI·KOSDAQ 지수의 영업 시각에 한국 수신일 적용',() => {
  const ix = Array(30).fill('0'); ix[0]='0001';ix[1]='140002';ix[2]='3213.25';
  const q = parseTrades('0|H0UPCNT0|001|'+ix.join('^'),'2026-12-02T05:00:02.005Z')[0];
  assert.equal(q.symbol,'KOSPI');assert.equal(q.price,3213.25);assert.equal(q.currency,'POINT');
  assert.equal(q.kind,'index');assert.equal(q.sourceTime,'2026-12-02T05:00:02.000Z');
});

function tail(length:number, fields:Record<number,string>) {
  const t = Array(length).fill(' ');
  for (const [at,value] of Object.entries(fields)) [...value].forEach((c,i) => { t[Number(at)+i] = c; });
  return t.join('');
}
test('KRX 마스터 꼬리에서 업종·상장주수·시총·거래 상태 추출',() => {
  const kospi = '005930   KR7005930003' + 'Samsung' + tail(227,{0:'ST',3:'0013',7:'0000',11:'0027',60:'N',62:'N',63:'00',
    113:'000000005969783',212:'003000000'});
  const kosdaq = '123456   KR7123456000' + 'Halted' + tail(221,{0:'ST',3:'1012',55:'Y',57:'Y',58:'02',108:'12',206:'7'});
  const [a] = parseMaster('KOSPI',strToU8(kospi));
  assert.equal(a.symbol,'005930'); assert.equal(a.name,'Samsung');
  assert.deepEqual(a.meta,{sectorLarge:'0013',sectorMedium:null,sectorSmall:'0027',industryCode:null,
    marketCapKrw:300_000_000_000_000,listedShares:5_969_783_000,tradingHalted:false,administrative:false,marketWarning:'00'});
  const [b] = parseMaster('KOSDAQ',strToU8(kosdaq));
  assert.equal(b.meta?.tradingHalted,true); assert.equal(b.meta?.administrative,true); assert.equal(b.meta?.marketWarning,'02');
  assert.equal(b.meta?.listedShares,12000); assert.equal(b.meta?.marketCapKrw,700_000_000);
});
test('미국 마스터 업종 분류 코드, 업종 코드 마스터 파싱',() => {
  const fields = Array(24).fill(''); Object.assign(fields,{0:'US',4:'AAPL',7:'Apple',8:'2',9:'USD',19:'45'});
  assert.equal(parseMaster('NASD',strToU8(fields.join('\t')))[0].meta?.industryCode,'45');
  assert.deepEqual(parseSectorCodes(strToU8('00001KOSPI\n10013Electronics   \nbad line\n')),
    [{division:'0',code:'0001',name:'KOSPI'},{division:'1',code:'0013',name:'Electronics'}]);
  assert.throws(() => parseSectorCodes(strToU8('\n')),/레코드 없음/);
});
