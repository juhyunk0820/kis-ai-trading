import {resolveAnchor} from './graph-anchor.ts';
import {validDay,type Reader} from './ontology.ts';
import {matchListings,lookupListing} from './ontology-identity.ts';
import {symbolPattern} from './semantic/refs.ts';

export type Market='KR'|'US';
export type Purpose='graph_read'|'market_brief'|'trade_review'|'portfolio';
export type Target={market:Market;day:string;at:Date;question:string;purpose:Purpose;
  symbols:string[];anchor:Awaited<ReturnType<typeof resolveAnchor>>};
export type Stop={status:'clarify'|'denied'|'insufficient'|'unavailable';reason:string;choices?:string[]};
const clarify=(reason:string,choices?:string[]):Stop=>({status:'clarify',reason,choices});
export function marketDate(market:Market,at:Date){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:market==='US'?'America/New_York':'Asia/Seoul'}).format(at);
}
export function checkClock(at:unknown,now:Date){
  if(at===undefined)return now;
  if(typeof at!=='string'||!validDay(at.slice(0,10))||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,6})?)?(Z|[+-]\d\d:\d\d)$/.test(at))return null;
  return Date.parse(at)<=+now?new Date(at):null;
}
export function eligibleAt(boundary:string,times:(string|Date|null|undefined)[]){
  const limit=Date.parse(boundary);
  return times.length>0&&times.every(t=>t!=null&&+new Date(t)<=limit);
}
export async function graphTarget(c:Reader,d:Record<string,unknown>,preview:boolean,now:Date):Promise<Target|Stop>{
  const cutoff=checkClock(d.asOf,now), question=typeof d.question==='string'?d.question.trim():'';
  if(!cutoff||question.length>600||(!preview&&!question))return clarify('질문과 결과 기준 시각을 확인하세요.');
  if(/(?:사줘|팔아|팔아줘|(?:매수|매도|주문|취소|중지|실행|발행|변경|설정|저장)\s*(?:해|하자|해줘|해봐|하라|부탁|해라|하세요|진행해))/u.test(question))
    return {status:'denied',reason:'근거 조회에서는 주문·발행·설정을 실행할 수 없습니다.'};
  const purpose=preview?d.kind:'graph_read';
  if(purpose!=='market_brief'&&purpose!=='trade_review'&&purpose!=='portfolio'&&purpose!=='graph_read'||preview&&purpose==='graph_read')return clarify('보고서 종류를 선택하세요.');
  const refPattern=/(?:decision|order|candidate|proposal|signal):[A-Za-z0-9_.:-]+|observation:[A-Za-z0-9_.:-]*/g;
  const found=(question.match(refPattern)??[]).map(r=>r.startsWith('observation:')?r.replace(/\.$/,''):r);
  const refs=new Set([...found,...(d.decision!==undefined?[String(d.decision)]:[])]);
  if(refs.size>1)return clarify('조회할 판단·주문·체결 관측 참조 한 건을 선택하세요.');
  const ref=[...refs][0];
  const anchor=ref?await resolveAnchor(c,ref,cutoff):null;
  if(refs.size&&!anchor)return clarify('이 시각에 확인할 수 있는 판단·주문·체결 관측 참조를 선택하세요.');
  if(anchor?.observation&&(purpose==='market_brief'||purpose==='portfolio'))
    return clarify('체결 관측은 개별 조회 또는 매매 결과 미리보기에서 확인하세요.');
  const at=anchor?.observedAt?new Date(anchor.observedAt):cutoff;
  const market=d.market??anchor?.market;
  if((market!=='US'&&market!=='KR')||(anchor&&market!==anchor.market)||
      (market==='US'?/국내|한국장/:/미국|해외/).test(question))return clarify('대상 시장을 확인하세요.');
  const dates=question.match(/\d{4}-\d\d-\d\d/g)??[];
  const day=d.day??anchor?.day??dates[0]??marketDate(market,at);
  if(typeof day!=='string'||!validDay(day)||day>marketDate(market,at)||dates.some(x=>x!==day)||
    (anchor&&anchor.day!==day)||(/어제|그날|지난주/.test(question)&&!anchor&&!d.day))return clarify('거래소 현지 거래일을 지정하세요.');
  const symbols=new Set<string>();
  if(anchor?.symbol)symbols.add(anchor.symbol);
  const explicit=d.symbol;
  if(explicit!==undefined&&explicit!==''){
    if(typeof explicit!=='string'||explicit.length>60)return clarify('종목 코드 또는 이름을 확인하세요.');
    const s=explicit.trim().toUpperCase();
    const listing=symbolPattern.test(s)?await lookupListing(c,market,s,at):null;
    const choices=listing?[listing]:await matchListings(c,market,s,at);
    if(choices.length!==1&&anchor?.symbol!==s)return clarify('종목을 한 개로 확인할 수 없습니다.',choices.map(x=>x.symbol));
    symbols.add(choices[0]?.symbol??s);
  }
  const tokens=question.replace(refPattern,' ').replace(/\d{4}-\d\d-\d\d/g,' ').match(/[a-zA-Z][a-zA-Z0-9.-]*|\d{6}|[가-힣A-Za-z0-9]{2,}/gu)??[];
  const terms=[...new Set(tokens.map(t=>t.replace(/(?:[.]+|에서|에게|으로|이랑|[와과을를이가의는은])$/u,'').toUpperCase())
    .filter(t=>t.length>1&&!['AI','GPT','AX','KIS','USD','KRW','KR','US'].includes(t)))];
  if(terms.length>50)return clarify('질문을 종목과 확인할 사실 중심으로 줄여 주세요.');
  if(!explicit&&!anchor&&terms.includes('DOW'))return clarify('다우 지수와 미국 주식 DOW 중 대상을 지정하세요. 주식은 종목 칸에 DOW를 입력하세요.',['DOW']);
  if(terms.length){
    const {rows}=await c.query<{term:string;symbols:string[]}>(`SELECT lower(a) term,array_agg(DISTINCT o.symbol ORDER BY o.symbol) symbols
      FROM ontology_codes o CROSS JOIN LATERAL unnest(o.aliases) a
      WHERE o.market=$1 AND o.known_from<=$2 AND (o.known_to IS NULL OR o.known_to>$2)
      AND o.valid_from<=$2 AND (o.valid_to IS NULL OR o.valid_to>$2) AND lower(a)=ANY($3::text[])
      GROUP BY lower(a) LIMIT 51`,[market,at,terms.map(t=>t.toLowerCase())]);
    for(const row of rows){
      if(row.symbols.length>1){
        if(!row.symbols.some(s=>symbols.has(s)))return clarify('동일한 이름의 종목이 있습니다. 코드를 지정하세요.',row.symbols.slice(0,10));
      }else symbols.add(row.symbols[0]);
    }
  }
  if(symbols.size>5)return clarify('한 번에 최대 5종목을 지정하세요.');
  if(((anchor||explicit)&&symbols.size>1)||(anchor&&!anchor.symbol&&symbols.size))return clarify('질문과 선택한 대상이 다릅니다.');
  return {market,day,at,question,purpose,symbols:[...symbols],anchor};
}
