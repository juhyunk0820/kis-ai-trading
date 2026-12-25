import assert from 'node:assert/strict';
import test from 'node:test';
import {KisClient} from '../src/kis/client.ts';
import {KisOrderRejected} from '../src/kis/http.ts';
import type {AccountMode,OrderRequest} from '../src/kis/types.ts';

const fixture = {appKey:'synthetic',appSecret:'synthetic',account:'11111111',product:'01'};
function replay(mode:AccountMode,handler:(url:URL,init:RequestInit,id:string)=>Response) {
  return new KisClient(mode,fixture,{intervalMs:0,fetch:(async (input,init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, mode === 'paper' ? 'openapivts.koreainvestment.com':'openapi.koreainvestment.com');
    assert.equal(init.redirect,'error');
    if (url.pathname === '/oauth2/tokenP') return Response.json({access_token:'synthetic',expires_in:'86400'});
    return handler(url,init,new Headers(init.headers).get('tr_id')!);
  }) as typeof fetch});
}
const us: OrderRequest = {market:'US',symbol:'IBM',exchange:'NYSE',side:'buy',quantity:2,price:225.81};
const kr: OrderRequest = {market:'KR',symbol:'005930',exchange:'KRX',side:'buy',quantity:3,price:35000};
const ok = (fields:object,tr_cont = '') => Response.json({rt_cd:'0',...fields},{headers:{tr_cont}});

test('매수·매도 주문의 시장별·계좌별 8개 거래 ID와 체결 전 접수', async () => {
  for (const mode of ['paper','live'] as const) {
    const ids:string[]=[];
    const client=replay(mode,(url,init,id) => {
      const b = JSON.parse(init.body as string);
      assert.equal(init.method,'POST'); assert.equal(b.ORD_DVSN,'00'); assert.equal(b.CANO,fixture.account);
      if (b.PDNO === 'IBM') {
        assert.equal(b.OVRS_EXCG_CD,'NYSE'); assert.equal(b.OVRS_ORD_UNPR,'225.81');
        assert.equal(b.SLL_TYPE,id.endsWith('1002U') ? undefined : '00');
        assert.match(url.pathname,/overseas-stock/);
      } else { assert.equal(b.EXCG_ID_DVSN_CD,'KRX'); assert.equal(b.ORD_UNPR,'35000'); }
      ids.push(id);
      return ok({output:{ODNO:'0012345678',KRX_FWDG_ORD_ORGNO:'10001',ORD_TMD:'113010'}});
    });
    for (const instrument of [kr,us]) for (const side of ['buy','sell'] as const) {
      assert.equal((await client.order({...instrument,side})).brokerOrderId,'0012345678');
    }
    assert.deepEqual(ids, mode === 'paper' ? ['VTTC0012U','VTTC0011U','VTTT1002U','VTTT1001U']:
      ['TTTC0012U','TTTC0011U','TTTT1002U','TTTT1006U']);
  }
});
test('주문 응답 유실, 토큰 만료, 호출 한도에도 재전송 금지', async () => {
  for (const failure of ['throw','EGW00201','EGW00123','missing receipt']) {
    let attempts=0;
    const client=replay('paper',() => {
      attempts++;
      if (failure === 'throw') throw new TypeError('fixture disconnected');
      if (failure === 'missing receipt') return ok({output:{}});
      return Response.json({rt_cd:'1',msg_cd:failure},{status:500});
    });
    await assert.rejects(client.order(us)); assert.equal(attempts,1);
  }
});
test('한국 미수 없는 매수수량과 미국 최대주문가능수량',async () => {
  const client=replay('paper',(url,init,id) => {
    assert.equal(init.method,'GET');
    if (id === 'VTTC8908R') {
      assert.equal(url.searchParams.get('ORD_UNPR'),'35000');
      return ok({output:{nrcvb_buy_qty:'3',max_buy_qty:'100'}});
    }
    assert.equal(id,'VTTS3007R'); return ok({output:{max_ord_psbl_qty:'12.000',ovrs_max_ord_psbl_qty:'300'}});
  });
  assert.equal(await client.buyableQuantity(kr),3); assert.equal(await client.buyableQuantity(us),12);
  await assert.rejects(client.order({...kr,quantity:0}));
});
test('미국 장전 구매력은 환전 관련 수량을 구분하고 주문 직전 지정가로 다시 조회한다', async () => {
  for (const mode of ['paper','live'] as const) {
    const prices:string[]=[];
    const client=replay(mode,(url,init,id)=>{
      assert.equal(id,mode==='paper'?'VTTS3007R':'TTTS3007R');
      assert.equal(init.method,'GET');
      assert.equal(url.pathname,'/uapi/overseas-stock/v1/trading/inquire-psamount');
      assert.equal(url.searchParams.get('ITEM_CD'),us.symbol);
      assert.equal(url.searchParams.get('OVRS_EXCG_CD'),us.exchange);
      prices.push(url.searchParams.get('OVRS_ORD_UNPR')!);
      return ok({output:{tr_crcy_cd:'USD',max_ord_psbl_qty:prices.length===1?'7.99999999999999999':'0',
        echm_af_ord_psbl_qty:'10.9',ovrs_max_ord_psbl_qty:'15',ovrs_ord_psbl_amt:'1750.25',exrt:'1450.5'}});
    });
    const {checkedAt,...power}=await client.usBuyingPower(us);
    assert.equal(new Date(checkedAt).toISOString(),checkedAt);
    assert.deepEqual(power,{quantity:7,afterExchangeQuantity:10,overseasQuantity:15,amountUsd:1750.25,exchangeRate:1450.5});
    assert.equal(await client.buyableQuantity({...us,price:229}),0);
    assert.deepEqual(prices,['225.81','229']);
  }
});
test('미국 구매력 누락·오류를 0이나 환전 이후 수량으로 대체하지 않는다', async () => {
  for(const invalid of [null,undefined,'',' ',false,'-2','2e3','0x10','1,000','9007199254740992']){
    const client=replay('paper',()=>ok({output:{tr_crcy_cd:'USD',max_ord_psbl_qty:invalid,
      ovrs_max_ord_psbl_qty:'100',echm_af_ord_psbl_qty:'90',ord_psbl_qty:'80',ovrs_ord_psbl_amt:invalid,exrt:invalid}}));
    const power=await client.usBuyingPower(us);
    assert.equal(power.quantity,null);
    assert.equal(power.amountUsd,null);
    assert.equal(power.exchangeRate,null);
    assert.equal(await client.buyableQuantity(us),null);
  }
  const client=replay('paper',()=>ok({output:{tr_crcy_cd:'KRW',ovrs_ord_psbl_amt:1000,exrt:0}}));
  const {checkedAt,...power}=await client.usBuyingPower(us);
  assert.deepEqual(power,{quantity:null,afterExchangeQuantity:null,overseasQuantity:null,amountUsd:null,exchangeRate:null});
  const fractional=replay('paper',()=>ok({output:{tr_crcy_cd:'USD',ovrs_ord_psbl_amt:'0',max_ord_psbl_qty:'+.5'}}));
  const partial=await fractional.usBuyingPower(us);
  assert.equal(partial.amountUsd,0);
  assert.equal(partial.quantity,0);
  await assert.rejects(client.usBuyingPower(kr));
  await assert.rejects(client.usBuyingPower({...us,side:'sell'}));
  await assert.rejects(client.usBuyingPower({...us,price:0}));
});
test('명시적 업무 거절만 분류하고 미확인·충돌 응답은 대사 대상으로 유지',async () => {
  const cases = [
    {fields:{msg_cd:'40910000',msg1:'모의투자 주문이 불가한 계좌입니다.'},http:200,refusal:true},
    {fields:{msg_cd:'40580000',msg1:'모의투자 장종료 되었습니다.'},http:200,refusal:true},
    {fields:{msg_cd:'40580000',msg1:'모의투자 장종료 직전 거래를 확인하십시오.'},http:200,refusal:false},
    {fields:{msg_cd:'EGW00302',msg1:'거래시간이 초과되었습니다. 직전 거래를 반드시 확인하세요.'},http:200,refusal:false},
    {fields:{msg_cd:'40910000',msg1:'모의투자 주문이 불가한 계좌입니다.',output:{ODNO:'0001234'}},http:200,refusal:false},
    {fields:{msg_cd:'40910000',msg1:'모의투자 주문이 불가한 계좌입니다.'},http:502,refusal:false},
  ];
  for (const item of cases){
    let attempts=0;
    const client=replay('paper',()=>{ attempts++;return Response.json({rt_cd:'1',...item.fields},{status:item.http}); });
    await assert.rejects(client.order(kr),error=> (error instanceof KisOrderRejected) === item.refusal);
    assert.equal(attempts,1);
  }
});
test('모의 미국 전체 조회 및 부분체결 누적, 다른 국가 거래 미포함', async () => {
  const client=replay('paper',(url,init,id) => {
    assert.equal(id,'VTTS3035R');
    for (const field of ['PDNO','OVRS_EXCG_CD','SORT_SQN','ODNO']) assert.equal(url.searchParams.get(field),'');
    const record = {ovrs_excg_cd:'NYSE',ord_dt:'20261201',odno:'000010',sll_buy_dvsn_cd:'02',pdno:'IBM',ft_ord_qty:'3',
      ft_ccld_qty:'2',ft_ccld_amt3:'201',ft_ccld_unpr3:'100',nccs_qty:'1'};
    return ok({output:[record,{...record,ovrs_excg_cd:'SEHK'}]});
  });
  const records=await client.executions({market:'US',from:'20261201',to:'20261202'});
  assert.equal(records.length,1); assert.equal(records[0].filledQuantity,2); assert.equal(records[0].averageFillPrice,100.5);
  assert.equal(records[0].status,'partial'); assert.equal(records[0].brokerOrderId,'000010');
});
test('미국 모의 미체결은 현지 거래일과 원주문 번호로 대조하며 실전에서는 호출하지 않는다',async()=>{
  const client=replay('paper',(url,init,id)=>{
    assert.equal(id,'VTTS3018R');
    assert.equal(url.searchParams.get('OVRS_EXCG_CD'),'NASD');
    assert.ok(url.pathname.endsWith('/inquire-nccs'));
    return ok({output:[{ovrs_excg_cd:'NASD',ord_dt:'20261214',dmst_ord_dt:'20261215',odno:'0011',orgn_odno:'0009',
      pdno:'XYZ',sll_buy_dvsn_cd:'01',ft_ord_qty:'5',ft_ccld_qty:'0',nccs_qty:'5'}]});
  });
  const pending=await client.paperUsOutstanding();
  assert.equal(pending?.[0].tradingDate,'20261214');
  assert.equal(pending?.[0].originalOrderId,'0009');
  assert.equal(await replay('live',()=>{throw Error('no live request')}).paperUsOutstanding(),undefined);
});
test('국내 일부체결 후 취소와 연속조회 중 반복 커서 거절', async () => {
  const record = {ord_dt:'20260102',odno:'000011',ord_gno_brno:'123',sll_buy_dvsn_cd:'01',pdno:'005930',ord_qty:'10',
    tot_ccld_qty:'4',tot_ccld_amt:'120000',rmn_qty:'0',cncl_cfrm_qty:'6'};
  const query = {market:'KR' as const,from:'20260102',to:'20260102'};
  const client=replay('paper',() => ok({output1:[record]}));
  assert.equal((await client.executions(query))[0].status,'cancelled');
  const broken=replay('paper',() => ok({output1:[record],ctx_area_nk100:'repeat'},'M'));
  await assert.rejects(broken.executions(query),/커서/);
});
