import { unzipSync } from 'fflate';
import type { Market, Instrument, InstrumentMeta, SectorCode } from './types.ts';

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
        result.push({market:'KR',exchange,symbol,name,meta:krMeta(exchange,line.slice(end))});
      }
    } else {
      const fields = line.split('\t');
      const [country,,,, symbol,, korean,english,kind,currency] = fields;
      if (country === 'US' && kind === '2' && currency === 'USD' && /^[A-Z0-9][A-Z0-9.-]{0,15}$/.test(symbol)) {
        result.push({market:'US',exchange,symbol,name:korean?.trim() || english?.trim() || symbol,
          ...(english?.trim() ? {englishName:english.trim()} : {}),meta:usMeta(fields[19])});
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

// Offsets inside the fixed-width tail of kospi_code.mst (227 chars) and kosdaq_code.mst (221 chars),
// from KIS open-trading-api stocks_info/종목마스터정보(코스피|코스닥).h.
const tails = {
  KOSPI:{halt:60,admin:62,warning:63,shares:113,cap:212},
  KOSDAQ:{halt:55,admin:57,warning:58,shares:108,cap:206},
} as const;
function code(raw: string) {
  const v = raw.trim();
  return /^\d{4}$/.test(v) && v !== '0000' ? v : null;
}
function count(raw: string, unit: number) {
  const v = raw.trim();
  return /^\d+$/.test(v) ? Number(v) * unit : null;
}
function flag(raw: string) {
  return raw === 'Y' ? true : raw === 'N' ? false : null;
}
export function krMeta(exchange: 'KOSPI' | 'KOSDAQ', tail: string): InstrumentMeta {
  const at = tails[exchange];
  const warning = tail.slice(at.warning,at.warning + 2).trim();
  return {
    sectorLarge:code(tail.slice(3,7)), sectorMedium:code(tail.slice(7,11)), sectorSmall:code(tail.slice(11,15)),
    industryCode:null,
    // 전일기준 시가총액 is in 100 million won; 상장 주수 is in thousands of shares.
    marketCapKrw:count(tail.slice(at.cap,at.cap + 9),100_000_000),
    listedShares:count(tail.slice(at.shares,at.shares + 15),1000),
    tradingHalted:flag(tail.slice(at.halt,at.halt + 1)),
    administrative:flag(tail.slice(at.admin,at.admin + 1)),
    marketWarning:/^\d{2}$/.test(warning) ? warning : null,
  };
}
function usMeta(industry: string | undefined): InstrumentMeta {
  const v = industry?.trim();
  return {sectorLarge:null,sectorMedium:null,sectorSmall:null,industryCode:v && /^[A-Za-z0-9]{1,12}$/.test(v) ? v : null,
    marketCapKrw:null,listedShares:null,tradingHalted:null,administrative:null,marketWarning:null};
}
/** idxcode.mst: 1 market-division digit, 4-digit sector code, 40-char name. */
export function parseSectorCodes(data: Uint8Array): SectorCode[] {
  const result: SectorCode[] = [];
  for (const line of new TextDecoder('euc-kr').decode(data).split(/\r?\n/)) {
    const division = line.slice(0,1), code = line.slice(1,5), name = line.slice(5,45).trim();
    if (/^\d$/.test(division) && /^\d{4}$/.test(code) && name) result.push({division,code,name});
  }
  if (!result.length) throw new Error('업종 코드 마스터에 레코드 없음');
  return result;
}
export async function loadSectorCodes(fetcher: typeof fetch = fetch): Promise<SectorCode[]> {
  const r = await fetcher('https://new.real.download.dws.co.kr/common/master/idxcode.mst.zip',
    {redirect:'error', signal:AbortSignal.timeout(20000)});
  if (!r.ok) throw new Error('업종 코드 마스터 HTTP ' + r.status);
  const data = new Uint8Array(await r.arrayBuffer());
  if (data.length > 4*1024*1024) throw new Error('업종 코드 압축 용량 초과');
  const files = unzipSync(data, {filter:file => file.name.toLowerCase() === 'idxcode.mst' && file.originalSize < 8*1024*1024});
  const content = Object.values(files)[0];
  if (!content) throw new Error('업종 코드 파일 누락');
  return parseSectorCodes(content);
}
