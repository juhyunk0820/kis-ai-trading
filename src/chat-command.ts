export type ChatOrder = {kind:'order'; term:string; market:'KR'|'US'|null; side:'buy'|'sell'; quantity:number; price:number|null; currency:string|null};
export type ChatRequest = ChatOrder | {kind:'pause'|'resume'|'report'} | {kind:'strategy';market:'KR'|'US';instruction:string};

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
  const match = /^(?:(국내|한국|미국|해외)\s+)?([\p{L}0-9][\p{L}0-9 .&-]{0,69}?)\s+(\d{1,10})\s*주(?:만|를)?\s*(?:(?:지정가\s*)?([\d,]+(?:\.\d+)?)\s*(원|달러|USD|KRW)(?:에|로)?\s*)?(매수|매도|구매|사|팔)(?:\s*(?:주문)?(?:해\s*(?:줘|주세요|봐|봐줘)|해주세요|하세요|해라|하기|해|줘|주세요|봐))?$/iu.exec(line);
  if (!match) return null;
  const [,region,term,q,p,unit,verb] = match;
  if (p && !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(p)) return null;
  const price = p ? Number(p.replaceAll(',','')) : null;
  if (Number(q)<1 || Number(q)>2147483647 || (price !== null && (!Number.isFinite(price) || price<=0))) return null;
  return {kind:'order',term:term.trim(),market:region ? (['국내','한국'].includes(region) ? 'KR' : 'US') : null,
    quantity:Number(q),price,currency:unit ? (/^(?:원|krw)$/i.test(unit) ? 'KRW':'USD') : null,
    side:['매도','팔'].includes(verb) ? 'sell' : 'buy'};
}
