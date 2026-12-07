import type { Instrument } from './kis/types.ts';
import { credentials, secAgentOf } from './config.ts';

type Filing = {title:string;date:string;url:string};
type Data = {
  filings:Filing[]; statements:Filing[]; metrics:{label:string;value:string}[];
  period:string|null; unit:string|null; source:string; notice:string|null;
  links:{title:string;url:string}[];
};
const dart = 'https://dart.fss.or.kr';
const sec = 'https://www.sec.gov';
function textOnly(html: string) {
  return html.replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;|&#xA0;/gi,' ').replace(/&amp;/g,'&')
    .replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\s+/g,' ').trim();
}
async function readPublic(url: string, options?: {headers:Record<string,string>}, maxBytes=2_500_000) {
  const result = await fetch(url, { ...options, redirect:'error', signal:AbortSignal.timeout(4500) });
  if (!result.ok || !result.body) throw Error('공식 자료 조회 대기');
  const reader = result.body.getReader(), decoder = new TextDecoder();
  let size=0, output='';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return output + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw Error('자료 크기 초과'); }
      output += decoder.decode(value,{stream:true});
    }
  } finally { reader.releaseLock(); }
}

export function dartFilings(html:string): Filing[] {
  const unique = new Map<string,Filing>();
  for (const m of html.matchAll(/<a\b[^>]*href="\/dsaf001\/main\.do\?rcpNo=(\d{14})"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const [id,title] = [m[1],textOnly(m[2])];
    if (title) unique.set(id, { title, url:dart+'/dsaf001/main.do?rcpNo='+id,
      date:id.slice(0,4)+'-'+id.slice(4,6)+'-'+id.slice(6,8) });
    if (unique.size >= 6) break;
  }
  return [...unique.values()];
}
// DART publishes each financial statement's table-of-contents coordinates on its index.
// Read only literal numeric coordinates, and construct links on DART's own host.
export function dartStatements(index:string,report:Filing): Filing[] {
  const id = new URL(report.url).searchParams.get('rcpNo');
  const entries:Filing[] = [];
  for (const block of index.split(/var node\d+\s*=\s*\{\};/).slice(1)) {
    const fields:Record<string,string>={};
    for (const m of block.matchAll(/node\d+\['(text|rcpNo|dcmNo|eleId|offset|length|dtd)'\]\s*=\s*"([^"]+)"/g)) {
      if (fields[m[1]] === undefined) fields[m[1]]=m[2];
    }
    const name = textOnly(fields.text ?? '').replace(/^[\d.\-\s]+/,'');
    if (!/^(?:연결\s*)?(?:재무상태표|(?:포괄)?손익계산서|현금흐름표)$/.test(name)) continue;
    if (fields.rcpNo!==id || !['dcmNo','eleId','offset','length'].every(k=>/^\d{1,12}$/.test(fields[k])) ||
      !/^dart[\w-]{0,16}\.xsd$/.test(fields.dtd)) continue;
    const params = new URLSearchParams();
    for (const key of ['rcpNo','dcmNo','eleId','offset','length','dtd']) params.set(key,fields[key]);
    entries.push({title:name,url:dart+'/report/viewer.do?'+params,date:report.date});
  }
  return entries;
}
export function dartMetrics(html:string) {
  const plain = textOnly(html), date=plain.match(/(\d{4})\s*[.년]\s*(\d{1,2})\s*[.월]\s*(\d{1,2})[일.]?\s*현재/);
  const unit=plain.match(/단위\s*[:：]\s*(백만원|천원|억원|원|백만달러|천달러|달러)\s*\)/)?.[1] ?? null;
  const period=date ? [date[1],date[2].padStart(2,'0'),date[3].padStart(2,'0')].join('-') : null;
  const metrics:Data['metrics']=[];
  if (period && unit) {
    for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=[...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m=>textOnly(m[1]));
      const label=cells[0]?.replace(/\s/g,'');
      if (['자산총계','부채총계','자본총계'].includes(label) && /^\(?-?[\d,]+(?:\.\d+)?\)?$/.test(cells[1] || '') &&
        !metrics.some(r=>r.label===label)) metrics.push({label,value:cells[1]});
    }
  }
  return {period,unit,metrics};
}

async function koreanSources(item:Instrument,out:Data) {
  const options = new URLSearchParams({textCrpNm:item.symbol,option:'corp',currentPage:'1',autoSearchCorp:'Y'});
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date()).replaceAll('-','');
  options.set('startDate', String(Number(day.slice(0,4))-2)+'0101');
  options.set('endDate',day);
  const listUrl = dart+'/dsab007/detailSearch.ax?'+options;
  const [recent,periodic] = await Promise.allSettled([
    readPublic(listUrl),readPublic(listUrl+'&publicType=A001&publicType=A002&publicType=A003'),
  ]);
  if (recent.status==='fulfilled') out.filings=dartFilings(recent.value);
  if (periodic.status==='fulfilled') out.statements=dartFilings(periodic.value);
  const report=out.statements[0];
  if (report) {
    const entries=dartStatements(await readPublic(report.url),report);
    const balance=entries.find(x=>x.title.replace(/\s/g,'')==='연결재무상태표') ??
      entries.find(x=>x.title==='재무상태표');
    out.statements=[...entries,...out.statements.slice(0,3)];
    if (balance) {
      Object.assign(out, dartMetrics(await readPublic(balance.url)));
      out.source='금융감독원 DART · '+balance.title+' · '+report.title;
    }
  }
  if (!out.filings.length || !out.metrics.length) out.notice='화면에서 확인되지 않은 수치는 회사의 정기공시 원문에서 확인할 수 있습니다.';
}

type CompanyFact = {end?:string;val?:number;form?:string;filed?:string;accn?:string};
type Taxonomy = Record<string,{units?:Record<string,CompanyFact[]>}>;
export function secMetrics(facts:Record<string,Taxonomy>) {
  const tags=facts['us-gaap'] ?? facts['ifrs-full'] ?? {};
  const groups=[
    ['자산총계','Assets'], ['부채총계','Liabilities'], ['자본총계','StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest','StockholdersEquity','Equity'],
  ];
  const selected=groups.map(([label,...keys])=>{
    const history=keys.flatMap(k => tags[k]?.units?.USD ?? []).filter(f => f.end && f.filed && typeof f.val==='number' &&
      Number.isFinite(f.val) && /^(10-[QK]|20-F|40-F)(\/A)?$/.test(f.form??''));
    history.sort((a,b)=>b.end!.localeCompare(a.end!) || b.filed!.localeCompare(a.filed!));
    return { label, fact:history[0] };
  });
  const period=selected.map(s=>s.fact?.end ?? '').sort().at(-1) || null;
  return {period,unit:period?'USD':null,metrics:selected.flatMap(({label,fact})=>
    fact?.end && fact.end===period ? [{label,value:fact.val!.toLocaleString('en-US')}] : [])};
}

let nextSecRequest=0;
async function secJson(url:string,agent:string) {
  // SEC fair-access allowance applies to all ticker/filing/fact reads combined.
  const now=Date.now(), slot=Math.max(now,nextSecRequest);
  nextSecRequest=slot+180;
  if (slot>now) await new Promise(resolve=>setTimeout(resolve,slot-now));
  return JSON.parse(await readPublic(url,{headers:{'User-Agent':agent}},16_000_000));
}
let tickerMap: {at:number;map:Promise<Map<string,string>>}|null=null;
async function usSources(item:Instrument,out:Data,agent:string) {
  if (!tickerMap || Date.now()-tickerMap.at>24*3600_000) {
    const map=secJson(sec+'/files/company_tickers.json',agent).then((body)=>{
      const result=new Map<string,string>();
      for (const record of Object.values(body) as {ticker:string;cik_str:number}[]) {
        if (Number.isSafeInteger(record.cik_str) && record.cik_str>0 && typeof record.ticker==='string')
          result.set(record.ticker.toUpperCase(),String(record.cik_str).padStart(10,'0'));
      }
      if (!result.size) throw Error('SEC 종목 목록 대기');
      return result;
    }).catch(error=>{tickerMap=null;throw error;});
    tickerMap={at:Date.now(),map};
  }
  const cik=(await tickerMap.map).get(item.symbol.replaceAll('.','-'));
  if (!cik) {out.notice='이 종목에 대응하는 SEC 발행사 식별번호를 확인할 수 없습니다.';return;}
  const [submissions,facts]=await Promise.allSettled([
    secJson('https://data.sec.gov/submissions/CIK'+cik+'.json',agent),
    secJson('https://data.sec.gov/api/xbrl/companyfacts/CIK'+cik+'.json',agent),
  ]);
  if (submissions.status==='fulfilled') {
    const r=submissions.value.filings?.recent;
    const reports:Filing[]=[];
    for(let i=0;i<(r?.form?.length??0);i++) {
      const accession=String(r.accessionNumber?.[i]??'');
      if (!/^\d{10}-\d{2}-\d{6}$/.test(accession)) continue;
      const title=String(r.form[i]), date=String(r.filingDate[i]);
      reports.push({title,date,url:sec+'/Archives/edgar/data/'+Number(cik)+'/'+accession.replaceAll('-','')+'/'+accession+'-index.htm'});
    }
    out.filings=reports.slice(0,6);
    out.statements=reports.filter(x=>/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(x.title)).slice(0,6);
  }
  if(facts.status==='fulfilled') Object.assign(out,secMetrics(facts.value.facts??{}));
  if (!out.filings.length || !out.metrics.length) out.notice='일부 공시 또는 USD 재무 수치가 확인되지 않았습니다. SEC 원문에서 확인하세요.';
}

export async function issuerSources(item:Instrument, fixture:boolean):Promise<Data> {
  const kr=item.market==='KR', symbol=encodeURIComponent(item.symbol);
  const url=kr?dart+'/dsab007/main.do?option=corp&textCrpNm='+symbol:sec+'/cgi-bin/browse-edgar?action=getcompany&owner=exclude&CIK='+symbol;
  const out:Data={filings:[],statements:[],metrics:[],period:null,unit:null,source:kr?'금융감독원 DART':'미국 SEC EDGAR',notice:null,
    links:[{title:kr?'DART 회사별 공시 원문':'SEC 회사별 공시 원문',url}]};
  if (!kr) out.links.push({title:'SEC 재무제표 · Form 10-K / 10-Q',url:url+'&type=10-'},{title:'SEC 외국 기업 연차보고서 · Form 20-F',url:url+'&type=20-F'});
  if (fixture) { out.notice='합성 계좌 · 외부 공시와 재무 수치를 조회하지 않습니다.';return out; }
  const secAgent = kr ? null : secAgentOf(await credentials().catch(() => ({})));
  try {
    if (kr) await koreanSources(item,out);
    else if (secAgent) await usSources(item,out,secAgent);
    else out.notice='SEC 조회용 연락처를 등록하면 수치를 표시합니다. 회사별 공시와 재무제표는 아래 SEC 원문에서 볼 수 있습니다.';
  } catch { out.notice='공식 자료 수신 대기 · 아래 원문에서 확인할 수 있습니다.'; }
  return out;
}
