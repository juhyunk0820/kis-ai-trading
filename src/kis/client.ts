import { KisHttp, object, rows, number, requiredNumber, string } from './http.ts';
import type { Dispatch, KisOptions } from './http.ts';
import { streamTrades, type StreamStatus } from './stream.ts';
import { BalanceEvidence, ExecutionEvidence } from './accounting.ts';
import type { AccountBalances, AccountMode, BrokerGateway, BrokerOrder, DailyPrice, ExecutionQuery, Holding, Instrument, KisCredentials, Market, OrderReceipt, OrderRequest, Quote, UsExchange } from './types.ts';

export const KR = '/uapi/domestic-stock/v1/';
export const US = '/uapi/overseas-stock/v1/';
const US_PRICE = '/uapi/overseas-price/v1/quotations/';
const codes = { NASD:'NAS', NYSE:'NYS', AMEX:'AMS' } as const;
const indexCodes = { KOSPI:'0001', KOSDAQ:'1001', NASDAQ:'COMP', DOW:'.DJI', SP500:'SPX' };
export type IndexSymbol = keyof typeof indexCodes;
export type UsBuyingPower = {
  quantity: number|null;
  afterExchangeQuantity: number|null;
  overseasQuantity: number|null;
  amountUsd: number|null;
  exchangeRate: number|null;
  checkedAt: string;
};

function nonnegative(value: unknown): number|null {
  const n = number(value);
  return n !== null && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
}
function wholeShares(value: unknown): number|null {
  const n = nonnegative(value);
  if (n === null) return null;
  if (n < 1) return 0;
  // Truncate decimal strings before floating-point rounding can add a share.
  return typeof value === 'string' ? Number(value.trim().split('.')[0]) : Math.floor(n);
}

export function exchangeCode(exchange?: string): UsExchange {
  if (!exchange || !Object.hasOwn(codes, exchange)) throw new Error('미국 거래소 코드 확인 필요');
  return exchange as UsExchange;
}
export function validateInstrument(market: Market, symbol: string, exchange?: string) {
  if (market === 'KR' && /^[0-9A-Z]{6}$/.test(symbol) && (!exchange || ['KRX','KOSPI','KOSDAQ'].includes(exchange))) return;
  if (market === 'US' && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(symbol)) { exchangeCode(exchange); return; }
  throw new Error('KIS 시장 또는 종목 코드 오류');
}
function calendarDay(market: Market) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone:market === 'KR' ? 'Asia/Seoul':'America/New_York' }).format().replaceAll('-', '');
}
export function dateValue(day: string): Date {
  if (!/^\d{8}$/.test(day)) throw new Error('거래일 형식 오류');
  const dt = new Date(day.slice(0,4) + '-' + day.slice(4,6) + '-' + day.slice(6) + 'T00:00:00Z');
  if (!Number.isFinite(dt.valueOf()) || dt.toISOString().slice(0,10).replaceAll('-','') !== day) throw new Error('거래일 범위 오류');
  return dt;
}
function dates(end: string, lookback: number) {
  const start = dateValue(end); start.setUTCDate(start.getUTCDate() - lookback);
  return { FID_INPUT_DATE_1:start.toISOString().slice(0,10).replaceAll('-',''), FID_INPUT_DATE_2:end, FID_PERIOD_DIV_CODE:'D' };
}
export type IndexDay = {tradingDate:string; open:number|null; high:number|null; low:number|null; close:number; volume:number|null};
export function parseIndexDays(input: unknown, prefix: 'bstp_nmix_'|'ovrs_nmix_', asOf: string): IndexDay[] {
  const out = new Map<string,IndexDay>();
  for (const row of rows(input)) {
    const tradingDate = string(row.stck_bsop_date);
    if (!/^\d{8}$/.test(tradingDate) || tradingDate > asOf) continue;
    const close = number(row[prefix+'prpr']);
    if (close === null || close <= 0) continue;
    const positive = (key: string) => { const v = number(row[prefix+key]); return v !== null && v > 0 ? v : null; };
    const open = positive('oprc'), high = positive('hgpr'), low = positive('lwpr');
    const whole = open !== null && high !== null && low !== null && high >= Math.max(open,close) && low <= Math.min(open,close);
    const volume = number(row.acml_vol);
    out.set(tradingDate, {tradingDate, open:whole ? open : null, high:whole ? high : null, low:whole ? low : null, close,
      volume:volume !== null && volume >= 0 ? volume : null});
  }
  return [...out.values()].sort((a,b) => a.tradingDate.localeCompare(b.tradingDate));
}
function readHolding(row: Record<string,unknown>, market: Market): Holding {
  const kr = market === 'KR';
  const symbol = string(row[kr ? 'pdno':'ovrs_pdno']);
  if (!symbol || (!kr && row.tr_crcy_cd !== 'USD')) throw new Error('KIS 잔고 종목/통화 확인 필요');
  return {market, symbol, exchange:kr ? 'KRX':exchangeCode(string(row.ovrs_excg_cd)), currency:kr ? 'KRW':'USD',
    name:string(row[kr ? 'prdt_name':'ovrs_item_name']) || symbol,
    quantity:requiredNumber(row[kr ? 'hldg_qty':'ovrs_cblc_qty']), availableQuantity:number(row.ord_psbl_qty),
    averagePrice:number(row.pchs_avg_pric), price:number(row[kr ? 'prpr':'now_pric2']),
    marketValue:number(row[kr ? 'evlu_amt':'ovrs_stck_evlu_amt'])};
}

export class KisClient implements BrokerGateway {
  readonly http: KisHttp;
  constructor(mode: AccountMode, credentials: KisCredentials, options: KisOptions = {}) {
    this.http = new KisHttp(mode, credentials, options);
  }
  async balances(): Promise<AccountBalances> {
    return (await this.balanceHistory()).balances;
  }
  async balanceHistory() {
    const h = this.http;
    const evidence=new BalanceEvidence();
    const holdings: Holding[] = [];
    let krw: number|null = null, usd: number|null = null, fx: number|null = null;
    const domestic = {...h.account, AFHR_FLPR_YN:'N', OFL_YN:'', INQR_DVSN:'01', UNPR_DVSN:'01',
      FUND_STTL_ICLD_YN:'N', FNCG_AMT_AUTO_RDPT_YN:'N', PRCS_DVSN:'00'};
    for await (const page of h.pages(KR+'trading/inquire-balance',h.id('TTTC8434R','VTTC8434R'),domestic,100)) {
      for (const row of rows(page.output1)) holdings.push(readHolding(row, 'KR'));
      krw ??= number(rows(page.output2)[0]?.dnca_tot_amt);
      if(h.mode==='paper')evidence.add('kr_balance','VTTC8434R','summary',page.output2);
    }
    // The paper service limits each balance query to one US exchange.
    const exchanges = h.mode === 'paper' ? Object.keys(codes) : ['NASD'];
    for (const exchange of exchanges) {
      for await (const page of h.pages(US+'trading/inquire-balance',h.id('TTTS3012R','VTTS3012R'),
        {...h.account, OVRS_EXCG_CD:exchange,TR_CRCY_CD:'USD'},200)) {
        for (const row of rows(page.output1)) holdings.push(readHolding(row,'US'));
        if(h.mode==='paper')evidence.add('us_balance','VTTS3012R',exchange,page.output2);
      }
    }
    const {body} = await h.request(US+'trading/inquire-present-balance',h.id('CTRP6504R','VTRP6504R'),
      {...h.account, WCRC_FRCR_DVSN_CD:'02',NATN_CD:'840',TR_MKET_CD:'00',INQR_DVSN_CD:'00'});
    const overseasSecuritiesKrw = number(object(body.output3).evlu_amt_smtl);
    // Execution-basis paper responses also provide the USD deposit and the broker's FX rate.
    const currency = (Array.isArray(body.output2) ? rows(body.output2) : []).find(row=>row.crcy_cd==='USD');
    if(h.mode==='paper'){
      evidence.add('present_total','VTRP6504R','summary',body.output3);
      if(currency)evidence.add('present_currency','VTRP6504R','USD',rows(body.output2).filter(row=>row.crcy_cd==='USD'));
    }
    usd = number(currency?.frcr_dncl_amt_2);
    fx = number(currency?.frst_bltn_exrt);
    if (fx!==null && fx<=0) fx=null;
    let totalNavKrw: number|null = null;
    if (h.mode === 'live') {
      const {body: allocation} = await h.request(KR+'trading/inquire-account-balance','CTRP6548R',
        {...h.account,INQR_DVSN_1:'',BSPR_BF_DT_APLY_YN:''});
      const breakdown = rows(allocation.output1);
      const expected = h.account.ACNT_PRDT_CD === '21' ? 17 : 20;
      if (breakdown.length === expected) totalNavKrw = number(breakdown.at(-1)?.real_nass_amt);
    }
    const balances:AccountBalances={mode:h.mode,receivedAt:new Date().toISOString(),holdings:holdings.filter(row => row.quantity !== 0),
      cash:{KRW:krw,USD:usd},exchangeRateUsdKrw:fx,totalNavKrw,overseasSecuritiesKrw};
    return {balances,evidence};
  }
  async quote(market: Market, symbol: string, exchange?: string): Promise<Quote> {
    validateInstrument(market,symbol,exchange);
    const kr = market === 'KR';
    const {body} = kr ? await this.http.request(KR+'quotations/inquire-price','FHKST01010100',
      {FID_COND_MRKT_DIV_CODE:'J',FID_INPUT_ISCD:symbol}) :
      await this.http.request(US_PRICE+'price','HHDFS00000300',{AUTH:'',EXCD:codes[exchangeCode(exchange)],SYMB:symbol});
    const price = requiredNumber(object(body.output)[kr ? 'stck_prpr':'last']);
    if (price <= 0) throw new Error('KIS 유효 시세 누락');
    return {market,symbol,currency:kr ? 'KRW':'USD',price,sourceTime:null,receivedAt:new Date().toISOString(),kind:'snapshot'};
  }
  async daily(market: Market, symbol: string, exchange?: string, asOf = calendarDay(market)): Promise<DailyPrice[]> {
    validateInstrument(market,symbol,exchange); dateValue(asOf);
    const kr = market === 'KR';
    const {body} = kr ? await this.http.request(KR+'quotations/inquire-daily-itemchartprice','FHKST03010100',
      {...dates(asOf,165), FID_COND_MRKT_DIV_CODE:'J',FID_INPUT_ISCD:symbol,FID_ORG_ADJ_PRC:'0'}) :
      await this.http.request(US_PRICE+'dailyprice','HHDFS76240000',
        {AUTH:'',EXCD:codes[exchangeCode(exchange)],SYMB:symbol,GUBN:'0',BYMD:asOf,MODP:'1'});
    return rows(body.output2).filter(row => string(row[kr ? 'stck_bsop_date':'xymd'])).map(row => {
      const tradingDate = string(row[kr ? 'stck_bsop_date':'xymd']); dateValue(tradingDate);
      const close = requiredNumber(row[kr ? 'stck_clpr':'clos']);
      const positive = (key: string) => { const v = number(row[key]); return v !== null && v > 0 ? v : null; };
      return {tradingDate,open:positive(kr ? 'stck_oprc':'open'),high:positive(kr ? 'stck_hgpr':'high'),
        low:positive(kr ? 'stck_lwpr':'low'),close,volume:number(row[kr ? 'acml_vol':'tvol'])};
    }).filter(row => row.close > 0 && row.tradingDate <= asOf).sort((a,b) => a.tradingDate.localeCompare(b.tradingDate)).slice(-100);
  }
  async index(symbol: IndexSymbol, asOf?: string) {
    if (!Object.hasOwn(indexCodes,symbol)) throw new Error('지수 코드 오류');
    const kr = symbol === 'KOSPI' || symbol === 'KOSDAQ';
    const {body} = await this.http.request(kr ? KR+'quotations/inquire-daily-indexchartprice' : US_PRICE+'inquire-daily-chartprice',
      kr ? 'FHKUP03500100':'FHKST03030100', {...dates(asOf ?? calendarDay(kr ? 'KR':'US'),10),
        FID_COND_MRKT_DIV_CODE:kr ? 'U':'N', FID_INPUT_ISCD:indexCodes[symbol]});
    const row = object(body.output1), name = kr ? 'bstp_nmix_prpr':'ovrs_nmix_prpr';
    const value = requiredNumber(row[name]);
    if (value <= 0) throw new Error('지수 시세 누락');
    const recent = rows(body.output2).map(r => string(r.stck_bsop_date)).filter(Boolean).sort().at(-1);
    return {symbol,value,changePercent:number(row[kr ? 'bstp_nmix_prdy_ctrt':'prdy_ctrt']),
      tradingDate:recent ?? null,receivedAt:new Date().toISOString(),kind:'snapshot' as const};
  }
  /** Index daily bars up to asOf (YYYYMMDD), oldest first: about 100 sessions per call. Used to keep index history. */
  async indexDaily(symbol: IndexSymbol, asOf: string): Promise<IndexDay[]> {
    if (!Object.hasOwn(indexCodes,symbol)) throw new Error('지수 코드 오류');
    dateValue(asOf);
    const kr = symbol === 'KOSPI' || symbol === 'KOSDAQ', p = kr ? 'bstp_nmix_' : 'ovrs_nmix_';
    const {body} = await this.http.request(kr ? KR+'quotations/inquire-daily-indexchartprice' : US_PRICE+'inquire-daily-chartprice',
      kr ? 'FHKUP03500100':'FHKST03030100', {...dates(asOf,140), FID_COND_MRKT_DIV_CODE:kr ? 'U':'N', FID_INPUT_ISCD:indexCodes[symbol]});
    return parseIndexDays(body.output2, p, asOf);
  }
  stream(items: Instrument[], onQuote:(quote:Quote)=>void, signal:AbortSignal, report?:(event:StreamStatus)=>void) {
    return streamTrades(this.http, items, onQuote, signal, report);
  }
  async usBuyingPower(req: OrderRequest): Promise<UsBuyingPower> {
    validateOrder(req);
    if (req.market !== 'US' || req.side !== 'buy') throw new Error('미국 매수 주문 기준 조회 필요');
    const h = this.http;
    const {body} = await h.request(US+'trading/inquire-psamount',h.id('TTTS3007R','VTTS3007R'),{
      ...h.account,OVRS_EXCG_CD:exchangeCode(req.exchange),OVRS_ORD_UNPR:String(req.price),ITEM_CD:req.symbol,
    });
    const row = object(body.output);
    const rate = nonnegative(row.exrt);
    return {
      quantity:wholeShares(row.max_ord_psbl_qty),
      afterExchangeQuantity:wholeShares(row.echm_af_ord_psbl_qty),
      overseasQuantity:wholeShares(row.ovrs_max_ord_psbl_qty),
      amountUsd:string(row.tr_crcy_cd) === 'USD' ? nonnegative(row.ovrs_ord_psbl_amt) : null,
      exchangeRate:rate !== null && rate > 0 ? rate : null,
      checkedAt:new Date().toISOString(),
    };
  }
  async buyableQuantity(req: OrderRequest): Promise<number|null> {
    // Never reuse a planning snapshot or substitute an indicative FX quantity.
    if (req.market === 'US') return (await this.usBuyingPower(req)).quantity;
    validateOrder(req);
    if (req.side !== 'buy') throw new Error('매수 주문 기준 조회 필요');
    const h = this.http;
    const {body} = await h.request(KR+'trading/inquire-psbl-order',h.id('TTTC8908R','VTTC8908R'),{
      ...h.account,PDNO:req.symbol,ORD_UNPR:String(req.price),ORD_DVSN:'00',CMA_EVLU_AMT_ICLD_YN:'N',OVRS_ICLD_YN:'N',
    });
    const amount = number(object(body.output).nrcvb_buy_qty);
    return amount !== null && amount >= 0 && Number.isSafeInteger(Math.floor(amount)) ? Math.floor(amount) : null;
  }
  async order(req: OrderRequest, dispatch?: Dispatch): Promise<OrderReceipt> {
    validateOrder(req);
    const h = this.http, buy = req.side === 'buy';
    const common = {...h.account,PDNO:req.symbol,ORD_DVSN:'00',ORD_QTY:String(req.quantity)};
    const {body} = req.market === 'KR'
      ? await h.request(KR+'trading/order-cash', buy ? h.id('TTTC0012U','VTTC0012U') : h.id('TTTC0011U','VTTC0011U'),
        {...common,ORD_UNPR:String(req.price),EXCG_ID_DVSN_CD:'KRX',...(!buy && {SLL_TYPE:'01'})},'POST','',dispatch)
      : await h.request(US+'trading/order',buy ? h.id('TTTT1002U','VTTT1002U') : h.id('TTTT1006U','VTTT1001U'),
        {...common,OVRS_EXCG_CD:exchangeCode(req.exchange),OVRS_ORD_UNPR:String(req.price),CTAC_TLNO:'',MGCO_APTM_ODNO:'',
          ORD_SVR_DVSN_CD:'0',...(!buy && {SLL_TYPE:'00'})},'POST','',dispatch);
    const receipt = object(body.output), brokerOrderId = string(receipt.ODNO);
    if (!/^\d+$/.test(brokerOrderId)) throw new Error('KIS 주문번호 확인 필요');
    return {brokerOrderId,branch:string(receipt.KRX_FWDG_ORD_ORGNO) || null,brokerTime:string(receipt.ORD_TMD) || null};
  }
  /** Compare historical US paper balances with the current unfilled list.
   * An empty result is not evidence of cancellation or expiry. */
  async paperUsOutstanding():Promise<BrokerOrder[]|undefined>{
    const h=this.http;
    if(h.mode!=='paper')return undefined;
    const result:BrokerOrder[]=[];
    for await(const page of h.pages(US+'trading/inquire-nccs','VTTS3018R',
      {...h.account,OVRS_EXCG_CD:'NASD',SORT_SQN:'DS'},200)){
      for(const row of rows(page.output)){
        if(!Object.hasOwn(codes,string(row.ovrs_excg_cd)))throw Error('미체결 거래소 확인 필요');
        result.push(parseOrder(row,'US'));
      }
    }
    return result;
  }
  onPaperHistory?:(history:ExecutionEvidence,observedAt:string)=>void;
  async executions(query: ExecutionQuery): Promise<BrokerOrder[]> {
    const {items,history,observedAt}=await this.executionHistory(query);
    if(this.http.mode==='paper'&&query.from===query.to&&history.length===1){
      try {this.onPaperHistory?.(history[0],observedAt);} catch { /* Accounting cannot block order reconciliation. */ }
    }
    return items;
  }
  async executionHistory(query:ExecutionQuery,active?:()=>boolean) {
    const guard=()=>{if(active&&!active())throw new Error('모의 이력 수집 일시 중지');};
    guard();
    dateValue(query.from); dateValue(query.to);
    if (query.from > query.to) throw new Error('체결 조회기간 확인 필요');
    const h = this.http, items: BrokerOrder[] = [];
    const history:ExecutionEvidence[]=[];
    if (query.market === 'US') {
      const paper = h.mode === 'paper';
      const evidence=new ExecutionEvidence('US',query.from,query.to,h.id('TTTS3035R','VTTS3035R'));
      history.push(evidence);
      for await (const page of h.pages(US+'trading/inquire-ccnl',evidence.tr_id,
        {...h.account,PDNO:paper ? '' : '%',ORD_STRT_DT:query.from,ORD_END_DT:query.to,SLL_BUY_DVSN:'00',CCLD_NCCS_DVSN:'00',
          OVRS_EXCG_CD:paper ? '' : 'NASD',SORT_SQN:paper ? '' : 'DS',ORD_DT:'',ORD_GNO_BRNO:'',ODNO:''},200)) {
        for (const row of rows(page.output)) {
          if (Object.hasOwn(codes,string(row.ovrs_excg_cd))) {
            const item=parseOrder(row,'US');items.push(item);
            if(paper)evidence.add(item,row);
          }else if(paper&&(!string(row.ovrs_excg_cd)||string(row.tr_crcy_cd)==='USD'))evidence.unexpected=true;
        }
        guard();
      }
    } else if (query.market === 'KR') {
      const today = dateValue(calendarDay('KR')), cutoff = new Date(today);
      cutoff.setUTCDate(1); cutoff.setUTCMonth(cutoff.getUTCMonth()-3);
      const last = new Date(Date.UTC(cutoff.getUTCFullYear(),cutoff.getUTCMonth()+1,0)).getUTCDate();
      cutoff.setUTCDate(Math.min(today.getUTCDate(),last));
      const day = (d: Date) => d.toISOString().slice(0,10).replaceAll('-','');
      const split = day(cutoff);
      const prev = day(new Date(cutoff.valueOf()-86400000));
      const ranges = [
        {from:query.from,to:query.to < split ? query.to : prev,id:h.id('CTSC9215R','VTSC9215R')},
        {from:query.from > split ? query.from : split,to:query.to,id:h.id('TTTC0081R','VTTC0081R')},
      ];
      for (const range of ranges.filter(r => r.from <= r.to)) {
        const evidence=new ExecutionEvidence('KR',range.from,range.to,range.id);
        history.push(evidence);
        for await (const page of h.pages(KR+'trading/inquire-daily-ccld',range.id,{...h.account,INQR_STRT_DT:range.from,
          INQR_END_DT:range.to,SLL_BUY_DVSN_CD:'00',CCLD_DVSN:'00',INQR_DVSN:'00',INQR_DVSN_3:'00',INQR_DVSN_1:'',
          PDNO:'',ORD_GNO_BRNO:'',ODNO:'',EXCG_ID_DVSN_CD:'KRX'},100)) {
          if(h.mode==='paper')evidence.addTotal(page.output2);
          for (const row of rows(page.output1)) {
            const item=parseOrder(row,'KR');items.push(item);
            if(h.mode==='paper')evidence.add(item,row);
          }
          guard();
        }
      }
    } else throw new Error('체결 조회 시장 오류');
    return {items,history,observedAt:new Date().toISOString()};
  }
}

function validateOrder(req: OrderRequest) {
  validateInstrument(req.market,req.symbol,req.exchange);
  if (!['buy','sell'].includes(req.side) || !Number.isSafeInteger(req.quantity) || req.quantity < 1 ||
      !Number.isFinite(req.price) || req.price <= 0 || !/^\d+(?:\.\d{1,8})?$/.test(String(req.price)) ||
      (req.market === 'KR' && !Number.isSafeInteger(req.price))) throw new Error('주문 방향·수량·지정가 확인 필요');
}
function parseOrder(row: Record<string,unknown>, market: Market): BrokerOrder {
  const kr = market === 'KR', symbol = string(row.pdno), brokerOrderId = string(row.odno), tradingDate = string(row.ord_dt);
  const side = string(row.sll_buy_dvsn_cd);
  if (!symbol || !/^\d+$/.test(brokerOrderId) || !['01','02'].includes(side)) throw new Error('KIS 주문 식별 필드 오류');
  dateValue(tradingDate);
  const orderedQuantity = requiredNumber(row[kr ? 'ord_qty':'ft_ord_qty']);
  const filledQuantity = requiredNumber(row[kr ? 'tot_ccld_qty':'ft_ccld_qty']);
  const remainingQuantity = number(row[kr ? 'rmn_qty':'nccs_qty']);
  const filledAmount = number(row[kr ? 'tot_ccld_amt':'ft_ccld_amt3']);
  if (orderedQuantity <= 0 || filledQuantity < 0 || filledQuantity > orderedQuantity || (remainingQuantity !== null && remainingQuantity < 0)) {
    throw new Error('KIS 주문 누적수량 오류');
  }
  let status: BrokerOrder['status'] = 'unknown';
  if (filledQuantity === orderedQuantity) status = 'filled';
  else if (string(row.prcs_stat_name) === '거부' || (number(row.rjct_qty) ?? 0) >= orderedQuantity - filledQuantity) status = 'rejected';
  else if (string(row.cncl_yn) === 'Y' || ((number(row.cncl_cfrm_qty) ?? 0) > 0 && remainingQuantity === 0) ||
    (row.rvse_cncl_dvsn === '02' && row.prcs_stat_name === '완료')) status = 'cancelled';
  else if (filledQuantity > 0) status = 'partial';
  else if (remainingQuantity !== null && remainingQuantity > 0) status = 'open';
  const original=string(row.orgn_odno);
  return {market,symbol,tradingDate,brokerOrderId,branch:string(row.ord_gno_brno) || null,side:side === '01' ? 'sell':'buy',
    ...(!kr && /^0*[1-9]\d*$/.test(original)?{originalOrderId:original}:{}),
    orderedQuantity,limitPrice:number(row[kr ? 'ord_unpr':'ft_ord_unpr3']),filledQuantity,remainingQuantity,filledAmount,status,
    averageFillPrice:filledQuantity > 0 ? (filledAmount !== null && filledAmount > 0 ? filledAmount / filledQuantity :
      number(row[kr ? 'avg_prvs':'ft_ccld_unpr3'])) : null};
}
