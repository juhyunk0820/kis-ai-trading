import { unzipSync } from 'fflate';
import type { Market, Instrument } from './types.ts';

const masters = {KOSPI:'kospi_code.mst',KOSDAQ:'kosdaq_code.mst',NASD:'nasmst.cod',NYSE:'nysmst.cod',AMEX:'amsmst.cod'} as const;
type Exchange = keyof typeof masters;
export function parseMaster(exchange: Exchange, data: Uint8Array): Instrument[] {
  const kr = exchange === 'KOSPI' || exchange === 'KOSDAQ';
  const result: Instrument[] = [];
  const decoder = new TextDecoder('euc-kr');
  for (const line of decoder.decode(data).split(/\r?\n/)) {
    if (!line) continue;
    if (kr) {
      const end = line.length - (exchange === 'KOSPI' ? 227 : 221);
      const symbol = line.slice(0,9).trim(), name = line.slice(21,end).trim();
      if (end >= 21 && line.slice(end,end + 2) === 'ST' && /^[A-Z0-9]{6}$/.test(symbol) && name) {
        result.push({market:'KR',exchange,symbol,name});
      }
    } else {
      const [country,,,, symbol,, korean,english,kind,currency] = line.split('\t');
      if (country === 'US' && kind === '2' && currency === 'USD' && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(symbol)) {
        result.push({market:'US',exchange,symbol,name:korean?.trim() || english?.trim() || symbol,
          ...(english?.trim() ? {englishName:english.trim()} : {})});
      }
    }
  }
  if (!result.length) throw new Error(exchange + ' 종목 마스터에 보통주 레코드 없음');
  return result;
}
export async function loadUniverse(market: Market, fetcher: typeof fetch = fetch): Promise<Instrument[]> {
  const exchanges: Exchange[] = market === 'KR' ? ['KOSPI','KOSDAQ'] : ['NASD','NYSE','AMEX'];
  const batches = await Promise.all(exchanges.map(async exchange => {
    const name = masters[exchange];
    const r = await fetcher('https://new.real.download.dws.co.kr/common/master/' + name + '.zip',
      {redirect:'error', signal:AbortSignal.timeout(20000)});
    if (!r.ok) throw new Error(exchange + ' 마스터 HTTP ' + r.status);
    const data = new Uint8Array(await r.arrayBuffer());
    if (data.length > 16*1024*1024) throw new Error('마스터 압축 용량 초과');
    const files = unzipSync(data, {filter:file => file.name.toLowerCase() === name && file.originalSize < 48*1024*1024});
    const content = Object.values(files)[0];
    if (!content) throw new Error('마스터 파일 누락');
    return parseMaster(exchange,content);
  }));
  return batches.flat();
}
