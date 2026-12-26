import {dateValue,exchangeCode} from './client.ts';
import type {Instrument} from './types.ts';

const exchanges={NASD:'NAS',NYSE:'NYS',AMEX:'AMS'};
export function usVenue(item:Instrument) {
  return exchanges[exchangeCode(item.exchange)];
}

// Some KIS responses omit the header. If present, it must belong to this request.
export function checkUsInstrument(item:Instrument, ...sections:unknown[]) {
  const code=usVenue(item)+item.symbol;
  for(const section of sections.flat()) {
    if(!section || typeof section!=='object')continue;
    const fields=section as Record<string,unknown>;
    const rsym=String(fields.rsym??'').trim().toUpperCase();
    const symbol=String(fields.code??'').trim().toUpperCase();
    if((rsym && rsym!=='D'+code && rsym!=='R'+code && rsym!==item.symbol) || (symbol && symbol!==item.symbol))
      throw Error('KIS 응답의 종목 또는 거래소가 일치하지 않습니다.');
  }
}

// KIS names these fields "호가일자 / 호가시간" without a zone. Do not convert
// this exchange-provided label to an invented UTC instant or use it for trading.
export function usBookTime(fields:Record<string,unknown>) {
  const d=fields.dymd,t=fields.dhms;
  if(typeof d!=='string'||typeof t!=='string'||!/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(t))return null;
  try {return dateValue(d).toISOString().slice(0,10)+' '+t.slice(0,2)+':'+t.slice(2,4)+':'+t.slice(4);}
  catch {return null;}
}
