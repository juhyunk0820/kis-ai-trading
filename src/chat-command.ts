export type ChatOrder = {kind:'order'; term:string; symbol?:string; market:'KR'|'US'|null; side:'buy'|'sell'; quantity:number; price:number|null; currency:string|null};
export type ChatRequest = ChatOrder | {kind:'order_help'|'pause'|'resume'|'report'} | {kind:'strategy';market:'KR'|'US';instruction:string};

const orderEnding = /(매수|매도|구매|사|팔)(?:\s*주문)?(?:\s*(?:해\s*(?:줘|주세요|봐(?:\s*줘)?|주실래요)|아\s*(?:줘|주세요|봐)|하세요|해라|하기|해|줘|주세요|봐))?$/u;
const orderDetails = /^(?:(국내|한국|미국|해외)\s+)?([\p{L}0-9][\p{L}0-9 .&-]{0,69}?)(?:\s*\(\s*([A-Z0-9][A-Z0-9.-]{0,15})\s*\)(?:을|를)?)?\s+(\d{1,10}|\d{1,3}(?:,\d{3}){1,3})\s*(?:주|개)(?:만을|만|를)?(?:\s*(?:지정가\s*)?([\d,]+(?:\.\d+)?)\s*(원|달러|USD|KRW)(?:에|로)?)?$/iu;
const hypothetical = /(?:라면|으면|다면|되면|르면|나면|경우(?:에는|에)?|일\s*때|만약|예를\s*들어|지\s*말고|라고)(?=[\s,])/u;

function parseOrder(line:string):ChatOrder|{kind:'order_help'}|null {
  const ending = orderEnding.exec(line);
  if (!ending || hypothetical.test(line)) return null;
  const prefix = line.slice(0,ending.index);
  const details = orderDetails.exec(prefix.trimEnd().replaceAll('（','(').replaceAll('）',')'));
  if (!details) {
    // Only a standalone trading verb is a fallback. Words such as "조사해줘" belong in regular chat.
    return !prefix || /\s$/u.test(prefix) ? {kind:'order_help'} : null;
  }
  const [,region,term,symbol,q,p,unit] = details;
  const quantity = Number(q.replaceAll(',',''));
  const price = p ? Number(p.replaceAll(',','')) : null;
  if (quantity<1 || quantity>2147483647 || (p && !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(p)) ||
      (price!==null && (!Number.isFinite(price) || price<=0))) return {kind:'order_help'};
  return {kind:'order',term:term.trim(),...(symbol ? {symbol:symbol.toUpperCase()} : {}),
    market:region ? (['국내','한국'].includes(region) ? 'KR' : 'US') : null,
    quantity,price,currency:unit ? (/^(?:원|krw)$/i.test(unit) ? 'KRW':'USD') : null,
    side:['매도','팔'].includes(ending[1]) ? 'sell':'buy'};
}

// Financial instructions are accepted only as a complete directive from the current owner message.
// Quoted examples, questions, conditional instructions and old conversation turns cannot dispatch an order.
export function parseChatCommand(message:string):ChatRequest|null {
  const line = message.trim().replace(/[.!。！]+$/u,'').trim();
  const strategy = /^(국내|한국|미국|해외)\s+((?:시장\s*)?(?:전략|후보|정렬|보유|최소|최대|등락률|거래량|프롬프트|고려사항|일봉|추가\s*조건)[\s\S]{1,2600}?(?:바꿔|설정|변경|수정|저장|추가|삭제|제거)(?:\s*(?:해\s*)?(?:줘|주세요|봐))?)$/u.exec(line);
  if (strategy) return {kind:'strategy',market:['국내','한국'].includes(strategy[1])?'KR':'US',instruction:strategy[2]};
  if (/[\r\n?？"'“”`]/u.test(line)) return null;
  const run = '(?:해\\s*(?:줘|주세요|봐|봐줘|주실래요)|해주세요|하세요|해라|하기|해)?';
  const control = new RegExp('^(?:자동\\s*(?:매매|주문)|신규\\s*주문)(?:을|를)?\\s*(일시\\s*중지|중지|정지|재개)\\s*'+run+'$','u').exec(line);
  if (control) return {kind:control[1] === '재개' ? 'resume' : 'pause'};
  if (new RegExp('^(?:포트폴리오\\s*)?(?:평가서|보고서)(?:를)?\\s*(?:생성|작성|발행)\\s*'+run+'$','u').test(line)
      || /^(?:포트폴리오\s*)?(?:평가서|보고서)(?:를)?\s*만들어\s*(?:줘|주세요)$/u.test(line)) return {kind:'report'};
  return parseOrder(line);
}
