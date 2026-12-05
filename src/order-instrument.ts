import {db} from './db.ts';
import type {Instrument, Market} from './kis/types.ts';

const normalized = (text:string) => text.replace(/\s+/gu,'').toLowerCase();
const describe = (item:Instrument) => (item.market==='KR'?'국내 ':'미국 ')+item.name+' ('+item.symbol+')';

// A familiar company name can also be part of an ADR, preferred share or fund name.
// An alias identifies one listing only while its current directory name and code both agree.
const hynixListing = {market:'KR',symbol:'000660',name:'SK하이닉스'} as const;
const nvidiaListing = {market:'US',symbol:'NVDA',name:'엔비디아',english:'nvidia'} as const;
const appleListing = {market:'US',symbol:'AAPL',name:'애플',english:'apple'} as const;
const orderAliases = new Map<string,{market:Market;symbol:string;name:string;english?:string}>([
  ['하이닉스',hynixListing],['에스케이하이닉스',hynixListing],['nvidia',nvidiaListing],['엔비디아',nvidiaListing],
  ['apple',appleListing],['애플',appleListing],
]);

function choices(rows:Instrument[]) {
  return rows.slice(0,5).map(describe).join(', ')+(rows.length>5?' 외':'')+
    '. 원하는 종목의 시장과 코드를 넣어 다시 요청해 주세요.';
}

export async function resolveOrderInstrument(term:string,market:Market|null,symbol?:string):Promise<Instrument|string> {
  const name=normalized(term);
  const terms=[name];
  if (name.length>1 && /[을를]$/u.test(name)) terms.push(name.slice(0,-1));
  const aliasCodes=terms.flatMap(t=>{const alias=orderAliases.get(t); return alias ? [alias.symbol] : [];});
  const {rows}=await db.query<Instrument>(`SELECT market,symbol,name,exchange,english_name AS "englishName" FROM instruments
    WHERE active AND ($1::text IS NULL OR market=$1) AND
      CASE WHEN $2::text IS NOT NULL THEN upper(symbol)=upper($2)
      ELSE lower(symbol)=ANY($3::text[]) OR lower(regexp_replace(name,'[[:space:]]+','','g'))=ANY($3::text[]) OR lower(regexp_replace(english_name,'[[:space:]]+','','g'))=ANY($3::text[]) OR symbol=ANY($4::text[]) END
    ORDER BY market,symbol`,[market,symbol??null,terms,aliasCodes]);

  for (const t of terms) {
    const exact=rows.filter(i=>normalized(i.name)===t || normalized(i.englishName??'')===t || (!symbol && normalized(i.symbol)===t));
    if(exact.length===1) return exact[0];
    if(exact.length>1) return '같은 이름 또는 코드로 여러 종목이 등록돼 있습니다. '+choices(exact);
    const alias=orderAliases.get(t);
    const found=alias && rows.find(i=>i.market===alias.market && i.symbol===alias.symbol &&
      (normalized(i.name)===normalized(alias.name) || (alias.english!==undefined &&
        [normalized(i.name),normalized(i.englishName??'')].some(n=>n===alias.english||n===alias.english+'inc.'||n===alias.english+'corporation'))));
    if(found) return found;
  }
  if (symbol) {
    if(!rows.length) return '주문 가능한 종목 목록에서 코드 '+symbol+'을 찾지 못했습니다. 시장과 코드를 확인해 주세요.';
    return '이름 ‘'+term+'’과 코드 '+symbol+'이 일치하지 않습니다. 해당 코드로 등록된 종목은 '+rows.map(describe).join(', ')+'입니다.';
  }

  const partial=terms.filter(t=>t.length>=2);
  if(partial.length) {
    const {rows:similar}=await db.query<Instrument>(`SELECT market,symbol,name,exchange FROM instruments
      WHERE active AND ($1::text IS NULL OR market=$1) AND EXISTS (
        SELECT 1 FROM unnest($2::text[]) AS search(term)
        WHERE strpos(lower(regexp_replace(name,'[[:space:]]+','','g')),term)>0
           OR strpos(lower(regexp_replace(english_name,'[[:space:]]+','','g')),term)>0)
      ORDER BY length(name),market,symbol LIMIT 6`,[market,partial]);
    if(similar.length) return '‘'+term+'’과 비슷한 종목이 있습니다. '+choices(similar);
  }
  return '주문 가능한 종목 목록에서 ‘'+term+'’을 찾지 못했습니다. 시장과 종목 코드 또는 정식 종목명을 입력해 주세요.';
}
