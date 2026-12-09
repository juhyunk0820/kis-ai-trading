import type {Market} from './kis/types.ts';

export type ChatOrder = {kind:'order'; term:string; symbol?:string; market:Market|null; side:'buy'|'sell'; quantity:number; price:number|null; currency:string|null};
export type ChatReport = {kind:'market_report'; market:Market};
export type ChatRequest = ChatOrder | ChatReport | {kind:'batch'; orders:ChatOrder[]; report?:ChatReport | {kind:'report'}} |
  {kind:'order_help'|'pause'|'resume'|'halt'|'unhalt'|'report'} | {kind:'strategy';market:Market;instruction:string};

const orderEnding = /(매수|매도|구매|사|팔)(?:\s*주문)?(?:\s*(?:해\s*(?:줘|주세요|봐(?:\s*줘)?|주실래요)|아\s*(?:줘|주세요|봐)|세요|하세요|해라|하기|해|줘|주세요|봐))?$/u;
const pricePart = String.raw`(?:지정가\s*)?([\d,]+(?:\.\d+)?)\s*(원|달러|USD|KRW)(?:에|로)?`;
const quantityPart = String.raw`(\d{1,10}|\d{1,3}(?:,\d{3}){1,3})\s*(?:주|개)(씩|만을|만|를)?`;
const details = new RegExp('^(.+?)\\s+'+quantityPart+'(?:\\s+'+pricePart+')?$','iu');
const leadingPrice = new RegExp('^(.+?)\\s+'+pricePart+'$','iu');
const target = /^(?:(국내|한국|미국|해외)\s+)?([\p{L}0-9][\p{L}0-9 .&-]{0,69}?)(?:\s*\(\s*([A-Z0-9][A-Z0-9.-]{0,15})\s*\))?$/iu;
const hypothetical = /(?:라면|으면|다면|되면|르면|나면|경우(?:에는|에)?|일\s*때|만약|예를\s*들어|지\s*말고|라고|이하일|이상일|오르면|내리면|하지\s*마)(?=[\s,]|$)/u;
// Recurring buys are strategies (card_strategy_schedule_start), not one-time orders.
const recurring = /(?:(?<!\p{L})매(?:일|주|월|달|\s*거래일)|날마다|주마다|달마다|매일매일|장이?\s*(?:열리면|시작하면|열릴\s*때)|개장(?:하면|\s*때|\s*시)|정기\s*(?:매수|구매)|적립식|꾸준히|계속\s*모)/u;
const regionMarket = (region:string):Market => ['국내','한국'].includes(region)?'KR':'US';
const punctuation = /[.!。！]+$/u;
const isDecimal = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;

function parseOrders(line:string):ChatOrder[]|null|false {
  const ending=orderEnding.exec(line);
  if (!ending) return null;
  const prefix=line.slice(0,ending.index);
  const match=details.exec(prefix.trimEnd());
  if (!match) return !prefix || /\s$/u.test(prefix) ? false : null;
  let [,names,q,distribution,p,unit]=match;
  const firstPrice=leadingPrice.exec(names);
  if (firstPrice) {
    if (p) return false;
    [,names,p,unit]=firstPrice;
  }
  const quantity=Number(q.replaceAll(',',''));
  const price=p?Number(p.replaceAll(',','')):null;
  if (quantity<1 || quantity>2147483647 || (p && !isDecimal.test(p)) ||
      (price!==null && (!Number.isFinite(price)||price<=0))) return false;
  const currency=unit?(/^(?:원|krw)$/i.test(unit)?'KRW':'USD'):null;
  const side=ending[1]==='매도'||ending[1]==='팔'?'sell':'buy';
  const each=/\s+각각$/u.test(names);
  if (each) names=names.replace(/\s+각각$/u,'');
  if (/(?:^|\s)시장가(?:$|\s)/u.test(names)) return false;
  const inherited=/^(국내|한국|미국|해외)\s+/u.exec(names);
  const terms=names.split(/\s*(?:,|、)\s*|\s+(?:및|그리고)\s+/u);
  if (terms.length>10 || (terms.length>1 && distribution!=='씩' && !each)) return false;
  const orders:ChatOrder[]=[];
  for (const raw of terms) {
    const clean=raw.trim().replace(/(?:\s+주식(?:을|를)?|(?<=\))[을를])$/u,'');
    const item=target.exec(clean);
    if (!item) return false;
    const [,region,term,symbol]=item;
    orders.push({kind:'order',term:term.trim(),...(symbol?{symbol:symbol.toUpperCase()}:{}),
      market:region?regionMarket(region):inherited?regionMarket(inherited[1]):null,quantity,price,currency,side});
  }
  return orders;
}

const run = '(?:해\\s*(?:줘|주세요|봐|봐줘|주실래요)|해주세요|하세요|해라|하기|해)?';
const reportEnding = new RegExp('^(?:(국내|한국|미국|해외)\\s*시장\\s*(?:관련\\s*)?|(포트폴리오)\\s*)?(?:평가서|보고서)(?:를)?\\s*(?:(?:생성|작성|발행|제출)\\s*'+run+'|만들어\\s*(?:줘|주세요))$','u');

function parseReport(line:string):ChatReport|{kind:'report'}|null {
  const report=reportEnding.exec(line);
  return report?(report[1]?{kind:'market_report',market:regionMarket(report[1])}:{kind:'report'}):null;
}

// Only this message's explicit instructions can become proposals. Approval is a separate operation.
export function parseChatCommand(message:string):ChatRequest|null {
  const line=message.trim().replace(punctuation,'').trim().replaceAll('（','(').replaceAll('）',')');
  const strategy = /^(국내|한국|미국|해외)\s+((?:시장\s*)?(?:전략|후보|정렬|보유|최소|최대|등락률|거래량|프롬프트|고려사항|일봉|추가\s*조건)[\s\S]{1,2600}?(?:바꿔|설정|변경|수정|저장|추가|삭제|제거)(?:\s*(?:해\s*)?(?:줘|주세요|봐))?)$/u.exec(line);
  if (strategy) return {kind:'strategy',market:regionMarket(strategy[1]),instruction:strategy[2]};
  if (/[?？"'“”‘’`]/u.test(line) || hypothetical.test(line) || recurring.test(line)) return null;
  const control = new RegExp('^(?:자동\\s*(?:매매|주문)|자율\\s*(?:매매|주문)|신규\\s*주문)(?:을|를)?\\s*(일시\\s*중지|중지|정지|재개)\\s*'+run+'$','u').exec(line);
  if (control) return {kind:control[1]==='재개'?'resume':'pause'};
  // 비상 정지 stops every new order, including the owner's own; it is lifted by an explicit 해제.
  if (new RegExp('^비상\\s*정지(?:를|을)?\\s*(?:해제|풀어)\\s*'+run+'(?:\\s*줘)?$','u').test(line)) return {kind:'unhalt'};
  if (new RegExp('^(?:비상\\s*정지|모든\\s*(?:신규\\s*)?주문(?:을|를)?\\s*(?:중지|정지))\\s*'+run+'$','u').test(line)) return {kind:'halt'};
  const reportOnly=parseReport(line);
  if (reportOnly) return reportOnly;

  const parts=line.split(/(?<=(?:매수|매도|구매))하고[,\s]*(?:그\s*후\s+|그리고\s+)?|(?:\r?\n)+|(?<=(?:해줘|해봐|주세요))[.!。！](?=\s+[\p{L}0-9])/u).map(p=>p.trim()).filter(Boolean);
  const orders:ChatOrder[]=[];
  let report:ReturnType<typeof parseReport>=null;
  for (const part of parts) {
    const parsedReport=parseReport(part);
    if (parsedReport && !report) { report=parsedReport; continue; }
    const parsed=parseOrders(part);
    if (!parsed) return parsed===false || orders.length || report ? {kind:'order_help'}:null;
    if (report) return {kind:'order_help'};
    orders.push(...parsed);
  }
  if (!orders.length) return null;
  if (orders.length>10) return {kind:'order_help'};
  return orders.length===1 && !report?orders[0]:{kind:'batch',orders,...(report?{report}:{})};
}
