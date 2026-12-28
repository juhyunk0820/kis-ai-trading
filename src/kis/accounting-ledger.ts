// Offline adapters only. No HTTP client, account parameters, tokens, worker hook
// or live switch. KIS examples_llm: inquire_period_trade_profit and inquire_period_trans.
import {pickAmounts,type KisFacts} from './accounting.ts';
import {object,string} from './http.ts';
import type {AccountMode,Market} from './types.ts';

function checkDate(value:string) {
  const date=value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6,8);
  if(!/^\d{8}$/.test(value)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
    throw new Error('유효한 거래일이 필요합니다.');
  return value;
}
export function ledgerDescriptor(mode:AccountMode,market:Market,from:string,to:string,exchange?:'NAS'|'NYS'|'AMS'){
  if(mode!=='live')throw new Error('모의 환경에서 제공되지 않는 정산 명세입니다.');
  if(checkDate(from)>checkDate(to))throw new Error('조회 기간을 확인하세요.');
  const base={method:'GET',market,from,to,pageSize:100} as const;
  if(market==='KR')return {...base,tr_id:'TTTC8715R',
    path:'/uapi/domestic-stock/v1/trading/inquire-period-trade-profit',
    params:{SORT_DVSN:'00',INQR_STRT_DT:from,INQR_END_DT:to,CBLC_DVSN:'00',PDNO:''}} as const;
  if(market!=='US'||!exchange||!['NAS','NYS','AMS'].includes(exchange))throw new Error('미국 거래소 확인 필요');
  return {...base,tr_id:'CTOS4001R',path:'/uapi/overseas-stock/v1/trading/inquire-period-trans',
    params:{ERLM_STRT_DT:from,ERLM_END_DT:to,OVRS_EXCG_CD:exchange,PDNO:'',SLL_BUY_DVSN_CD:'00',LOAN_DVSN_CD:''}} as const;
}
const amounts={
  KR:'buy_qty buy_amt sll_qty sll_amt fee tl_tax loan_int rlzt_pfls',
  US:'ccld_qty amt_unit_ccld_qty ft_ccld_unpr2 ovrs_stck_ccld_unpr tr_frcr_amt2 tr_amt frcr_excc_amt_1 wcrc_excc_amt dmst_frcr_fee1 frcr_fee1 dmst_wcrc_fee ovrs_wcrc_fee erlm_exrt'
};
const totals={
  KR:'sll_tr_amt_smtl sll_fee_smtl sll_tltx_smtl sll_excc_amt_smtl buy_tr_amt_smtl buy_fee_smtl buy_tax_smtl buy_excc_amt_smtl tot_qty tot_tr_amt tot_fee tot_tltx tot_excc_amt tot_rlzt_pfls',
  US:'frcr_buy_amt_smtl frcr_sll_amt_smtl dmst_fee_smtl ovrs_fee_smtl'
};

// Registration date (ERLM), transaction date, settlement date and execution
// date can differ. Do not infer an FX conversion or allocate period totals.
export function parseLedgerPage(request:ReturnType<typeof ledgerDescriptor>,payload:unknown) {
  const {market,from,to,tr_id}=request;
  const body=object(payload);
  if(body.rt_cd!=='0')throw new Error('정산 명세 응답 확인 필요');
  const details:KisFacts[]=[];
  const summaries:KisFacts[]=[];
  for(const section of [body.output1,body.output2]){
    for(const input of Array.isArray(section)?section:[section]){
      const row=object(input);
      if(!('pdno' in row)&&!('trad_dt' in row)){
        const summary=pickAmounts(row,totals[market]);
        if(Object.values(summary).some(v=>v!==null))summaries.push(summary);
        continue;
      }
      const symbol=string(row.pdno);
      const trade=checkDate(string(row.trad_dt));
      const fields=pickAmounts(row,amounts[market]);
      if(market==='KR'){
        if(!/^[0-9A-Z]{6}$/.test(symbol)||trade<from||trade>to)throw new Error('국내 매매 명세 대사 보류');
        details.push({...fields,trad_dt:trade,symbol});
      }else{
        const side=string(row.sll_buy_dvsn_cd);
        if(!/^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(symbol)||string(row.crcy_cd)!=='USD'||!['01','02'].includes(side))
          throw new Error('해외 매매 명세 대사 보류');
        details.push({...fields,trad_dt:trade,symbol,side:side==='01'?'sell':'buy',currency:'USD',
          sttl_dt:string(row.sttl_dt)?checkDate(string(row.sttl_dt)):null,fx_basis:'registration'});
      }
    }
  }
  return {market,tr_id,from,to,details,summaries,confirmed:false};
}
