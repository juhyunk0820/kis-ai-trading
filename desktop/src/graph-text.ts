export type GraphMarket='KR'|'US';
export const formats=[
  ['graph','근거 추적'],['market_brief','장전 시장'],['trade_review','매매 결과'],['portfolio','포트폴리오'],
] as const;
export type Format=typeof formats[number][0];
export type Anchor={decision:string;market:GraphMarket;day:string;asOf:string};
export type Inputs={question:string;market:GraphMarket;day:string;symbol:string;asOf:string;kind:Format;useModel:boolean;semantic:boolean};
export type Availability={read:boolean;preview:boolean;paid:boolean;embedding:boolean;comparison?:{
  title:string;rows:{name:string;a:string;b:string;note:string}[];note:string;
}};
export const graphEndpoint='/api/ai/quality/graph';
export const previewEndpoint='/api/ai/quality/preview';
export const groups={then:'판단 당시',outcome:'관측 결과',document:'관련 자료',limit:'확인 제한'};
export type Claim={id:string;text:string;group:keyof typeof groups;factIds:string[]};
export type Fact={id:string;label:string;value:number|string;unit:string;knownAt:string;path:string[];revision?:number;locator?:string;root:string;url?:string;excerpt?:string};
export function articleLink(value?:string){
  return typeof value==='string'&&/^https:\/\/(?:www\.)?sbhnews\.com\/[^\s\\]*$/i.test(value)&&
    !/[\u0000-\u001f\u007f]/.test(value)?value:null;
}
type Ready={status:'ready';market:GraphMarket;day:string;asOf:string;preview:boolean;proof:string;
  model:string|null;search:string;warning?:string;claims:Claim[];facts:Fact[]};
export type Answer=Ready|{status:'clarify'|'denied'|'unavailable'|'conflict'|'insufficient';reason:string;choices?:string[]};

export function kstInput(value:string){
  if(!value.trim())return undefined;
  const m=/^(\d{4}-\d\d-\d\d)[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
  if(!m)return null;
  const iso=m[1]+'T'+m[2]+':'+m[3]+':'+(m[4]??'00');
  const local=new Date(iso+'Z');
  if(!Number.isFinite(+local)||!local.toISOString().startsWith(iso))return null;
  return new Date(+local-9*3600000).toISOString();
}
export type DeskDraft=ReturnType<typeof import('../../web/desk-core.js').inquiry>;
export function graphRequest(input:Inputs,cap:Availability,requestId:string,anchor?:Anchor,draft?:DeskDraft){
  if(anchor&&draft)throw Error('하나의 조회 기준만 지정하세요.');
  const ref=anchor??draft;
  const preview=!anchor&&input.kind!=='graph';
  if(preview?!cap.preview:!cap.read)throw Error('선택한 조회 경로가 중지되었습니다.');
  const question=input.question.trim();
  if(!preview&&!question)throw Error('조회할 내용을 입력하세요.');
  const day=ref?.day??input.day.trim();
  if(day&&(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))
    throw Error('거래일을 YYYY-MM-DD 형식으로 입력하세요.');
  const asOf=ref?.asOf??kstInput(input.asOf);
  if(asOf===null)throw Error('기준 시각을 YYYY-MM-DD HH:mm 형식으로 입력하세요.');
  const symbol=ref?.decision?'':draft?.symbol??input.symbol.trim();
  return {path:preview?previewEndpoint:graphEndpoint,body:{requestId,question,market:ref?.market??input.market,
    ...(ref?.decision?{decision:ref.decision}:{}),...(symbol?{symbol}:{}),...(day?{day}:{}),...(asOf?{asOf}:{}),
    ...(preview?{kind:input.kind}:{}),useModel:cap.paid===true&&input.useModel,
    semantic:cap.embedding===true&&input.semantic&&!ref&&!symbol&&!!question}};
}
export function checkedDetail(old:Ready,reply:Answer,id:string){
  if(reply.status!=='ready'||!old.proof||reply.proof!==old.proof||old.market!==reply.market||old.day!==reply.day||
    old.asOf!==reply.asOf||old.preview!==reply.preview||!reply.claims.some(c=>c.factIds.includes(id)))return null;
  return reply.facts.find(f=>f.id===id)??null;
}
