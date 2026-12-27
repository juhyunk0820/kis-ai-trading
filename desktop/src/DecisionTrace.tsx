import React,{useEffect,useState} from "react";
import {Text,View,StyleSheet} from "react-native";
import {Button,Box} from "./controls";
import {theme} from "./theme";
import {HttpError,request,type Session} from "./connection";
import {label,when,shares,ontologyPath as path} from "./ontology-text";
import {pct,states} from "./evaluation-text";
import {LineageBox} from "./Lineage";
import {GraphRead} from './GraphRead';

type Access={session:Session;onExpired:()=>void};
type Launcher=Access&{market?:string;symbol?:string;decision?:string;asOf?:string};
type Row={ref:string;name:string;symbol:string|null;kind:string;side:string|null;rank:number|null;proposed:number|null;allowed:number|null;blocked:string|null};
type Days={market:string;day:string;days:string[];capture:string;entries:Row[];
  screen:null|{stage:string;message:string|null;attempts:number;counts:Record<string,number>;offset:number;total:number;items:{symbol:string;reason:string}[]}};
type Listing={issuer:{name:string;provider:string}|null;sector:{name:string|null;code:string}|null;exchange:string;aliases:string[]};
type Doc={title:string;ref:string;revision:number;kind:string;knownAt:string};
type Edition=Doc&{excerpt:string|null;mentions:{symbol:string;locator:string}[]};
type Item=Row&{day:string;market:string;marketCutoff:string;cutoffExact:boolean;requestedAt:string;reason:string|null;model:string;strategy:number|null;
  delivery:string;documents:{title:string;edition:string|null}[];outcomeAsOf:string;listing:Listing|null;closeDay:string|null;close:number|null;
  power:{shares:number|null;at:string|null;estimate:number|null;afterExchangeShares:number|null}|null;
  execution:{status:string;quantity:number|null;filled:number|null;directed:boolean;order:string|null;
    checks:{id:string;at:string;available:number|null;detail:string|null;sent:boolean|null;quote:{price:number}|null;status:string}[]};
  otherSources:{source:string;side:string;status:string;filled:number|null}[];
  outcome:null|{asOf:string;stale:boolean;rows:{horizon:number;benchmark:string;relative:number|null;state:string}[]}};
type Health={markets:{market:string;total:number;indexed:number;verified:number;missing:number;orphans:number}[];
  stats:{listings:number;issuers:number;editions:number;missingCandidates:number;candidateCount:number;lastSync:string|null}};

const Revision=React.createContext(0);
function Fetch<T>({url,session,onExpired,children}:Access&{url:string;children:(data:T)=>React.ReactNode}){
  const [loaded,set]=useState<{key:string;data?:T;error?:string}>();
  const revision=React.useContext(Revision);
  const key=JSON.stringify([session.base,session.token,url,revision]);
  useEffect(()=>{
    let active=true;
    request<T>(session.base,url,session.token).then(data=>{if(active)set({key,data})})
      .catch(e=>{
        if(!active)return;
        if(e instanceof HttpError&&e.status===401)return onExpired();
        set({key,error:e instanceof HttpError&&e.status===403?"오너 인증이 필요합니다.":
          e instanceof HttpError&&e.status===404?"현재 권한이나 해당 시점에서 확인 가능한 기록이 없습니다.":"자료 연결 대기 · 다시 조회해 주세요."});
      });
    return ()=>{active=false};
  },[key]);
  if(loaded?.key!==key)return <Text style={s.note}>확인 중…</Text>;
  if(!loaded.data)return <Text accessibilityRole="alert" style={s.warn}>{loaded.error}</Text>;
  return <>{children(loaded.data)}</>;
}
function Editions({docs,decision,...access}:Access&{docs:{ref:string;title:string}[];decision?:string}){
  const [ref,open]=useState("");
  return <>{docs.map(d=><View key={d.ref} style={s.block}>
    <Text selectable style={s.body}>{d.title}</Text>
    <Button secondary onPress={()=>open(ref===d.ref?"":d.ref)}>{ref===d.ref?"닫기":"자료 판 확인"}</Button>
    {ref===d.ref&&<Fetch<Edition> {...access} url={path("edition",{ref,decision})}>{e=><>
      <Text style={s.em}>{label(e.kind)} · {e.revision}판 · {when(e.knownAt)}</Text>
      {!!e.excerpt&&<Text selectable style={s.body}>{e.excerpt}</Text>}
      <Text style={s.note}>{e.mentions.length?"연결 종목 · "+[...new Set(e.mentions.map(m=>m.symbol))].join(" · "):"당시 확인된 종목 연결 없음"}</Text>
    </>}</Fetch>}
  </View>)}</>;
}
function Company({data}:{data:Listing|null}){
  return <Text style={s.note}>{data?[data.exchange,data.issuer?data.issuer.name+" ("+data.issuer.provider+")":"발행사 미확인",
    data.sector?.name??data.sector?.code??"업종 미확인",...new Set(data.aliases)].join(" · "):"해당 시점의 종목 연결 미확인"}</Text>;
}
function Trace({decision,asOf,...access}:Access&{decision:string;asOf?:string}){
  const [after,show]=useState(false);
  const [linked,link]=useState(false);
  const [ask,setAsk]=useState(false);
  return <Fetch<Item> {...access} url={path("decision",{ref:decision,outcomeAsOf:asOf})}>{d=>{
    const x=d.execution;
    return <View style={s.block}>
      <Text style={s.em}>{d.day} · {d.name} · {label(d.kind)}{d.kind.includes("hold")?" ("+label(d.side)+")":""}</Text>
      <View style={s.row}>
        <Button secondary={after} selected={!after} onPress={()=>show(false)}>당시 근거</Button>
        <Button secondary={!after} selected={after} onPress={()=>show(true)}>이후 결과</Button>
        <Button secondary={!ask} selected={ask} onPress={()=>setAsk(v=>!v)}>{ask?'질문 닫기':'이 판단에 질문'}</Button>
      </View>
      {ask&&(d.market==='KR'||d.market==='US')&&<GraphRead {...access} anchor={{market:d.market,day:d.day,decision,asOf:d.outcomeAsOf}}/>}
      {!after?<View style={s.gap}>
        <Company data={d.listing}/>
        <Text style={s.note}>{d.model} · 전략 {d.strategy??"미확인"} · {d.cutoffExact?"시장 자료 기준":"선별 시각 상한"} {when(d.marketCutoff)}</Text>
        {d.symbol&&<Text style={s.body}>{d.closeDay} 종가 {d.close?.toLocaleString("ko-KR")} {d.market==="US"?"USD":"KRW"}</Text>}
        {d.proposed!=null&&<Text style={s.body}>제안 {shares(d.proposed)} → 제한 적용 {shares(d.allowed)} {d.blocked?label(d.blocked):""}</Text>}
        <Text selectable style={s.body}>{d.reason||"확인된 개별 사유 없음"}</Text>
        {d.power&&<Text style={s.note}>장전 현금 추정 {shares(d.power.estimate)}{d.market==="US"?" · 환전 후 "+shares(d.power.afterExchangeShares)+" · KIS 가능 "+shares(d.power.shares)+" · "+when(d.power.at):""}</Text>}
        <Text style={s.em}>{label(d.delivery)} · 명시 인용 수집 미지원</Text>
        <Text style={s.note}>모델 요청 {when(d.requestedAt)} · 관련 전달 문서 {d.documents.length}건</Text>
        <Editions {...access} decision={decision} docs={d.documents.flatMap(doc=>doc.edition?[{ref:doc.edition,title:doc.title}]:[])}/>
      </View>:<View style={s.gap}>
        <Text style={s.note}>결과 기준 {when(d.outcomeAsOf)}</Text>
        <Text style={s.em}>{label(x.status)}{x.directed?" · 오너 개입":""}{x.order?" · 체결 "+shares(x.filled)+" / 주문 "+shares(x.quantity):""}</Text>
        {x.checks.map(c=><Text key={c.id} selectable style={s.body}>{when(c.at)} · {c.detail||label(c.status)} · 가능 {shares(c.available)}
          {c.quote?" · 시세 "+c.quote.price.toLocaleString("ko-KR"):""} · {c.sent===null?"전송 미확정":c.sent?"전송":"미전송"}</Text>)}
        {x.order&&!asOf&&<Button secondary onPress={()=>link(!linked)}>{linked?"경위 닫기":"현재 주문 경위"}</Button>}
        {x.order&&!asOf&&linked&&<LineageBox {...access} start={x.order}/>}
        {d.otherSources.map((o,i)=><Text key={i} style={s.note}>별도 경로 · {label(o.source)} {label(o.side)} · {label(o.status)} · 체결 {shares(o.filled)}</Text>)}
        {d.outcome?<><Text style={s.note}>{d.outcome.stale?"이전 평가본":"평가본"} · {when(d.outcome.asOf)}</Text>
          {d.outcome.rows.map(r=><Text key={r.horizon} style={s.body}>{r.horizon}거래일 · {r.benchmark} 대비 {r.relative==null?states[r.state]??"미확인":pct(r.relative,true)}</Text>)}</>:<Text style={s.note}>해당 시각까지 연결된 성과 평가본 없음</Text>}
      </View>}
    </View>;
  }}</Fetch>;
}

function Browser({market:initial,symbol,...access}:Launcher){
  const [market,choose]=useState(initial??"KR"),[day,date]=useState(""),[offset,page]=useState(0),[selected,select]=useState("");
  const reset=(d:string)=>{date(d);page(0);select("")};
  return <View style={s.gap}>
    {!symbol&&<View style={s.row}>{["KR","US"].map(m=><Button key={m} secondary={market!==m} selected={market===m}
      onPress={()=>{choose(m);reset("")}}>{m==="KR"?"국내":"미국"}</Button>)}</View>}
    {symbol&&<Fetch<{listing:Listing;editions:Doc[]}> {...access} url={path("listing",{market,symbol})}>{v=><>
      <Company data={v.listing}/><Editions {...access} docs={v.editions}/>
    </>}</Fetch>}
    <Fetch<Days> {...access} url={path("decisions",{market,day,symbol,offset:String(offset)})}>{data=>{
      const index=data.days.indexOf(data.day),f=data.screen;
      return <>
        <View style={s.row}>
          <Button secondary disabled={index<0||index+1>=data.days.length} onPress={()=>reset(data.days[index+1])}>이전 회차</Button>
          <Text style={s.em}>{data.day} · {label(data.capture)}</Text>
          <Button secondary disabled={index<=0} onPress={()=>reset(data.days[index-1])}>다음 회차</Button>
        </View>
        {f&&<Text style={s.note}>{label(f.stage)} · {f.attempts}회 시도 · {f.message||Object.entries(f.counts).map(([key,n])=>key+" "+n).join(" / ")}</Text>}
        {selected?<><Button secondary onPress={()=>select("")}>목록으로</Button><Trace {...access} decision={selected}/></>:
          <>{data.entries.map(row=><View key={row.ref} style={s.line}>
            <Text style={s.name}>{row.rank?row.rank+" · ":""}{row.name} {row.symbol}</Text>
            <Button secondary onPress={()=>select(row.ref)}>{label(row.kind)+(row.kind.includes("hold")?" · "+label(row.side):"")+(row.proposed==null?"":" "+shares(row.proposed))+"  ›"}</Button>
          </View>)}
          {!data.entries.length&&<Text style={s.note}>선택한 조건의 개별 판단 기록 없음</Text>}
          {!!f?.total&&<>
            <Text style={s.em}>1차 선별 · {f.total}종목</Text>
            <Text selectable style={s.note}>{f.items.map(i=>i.symbol+" "+i.reason).join("   ·   ")}</Text>
            {f.total>50&&<View style={s.row}><Button secondary disabled={!offset} onPress={()=>page(offset-50)}>이전 50개</Button>
              <Button secondary disabled={offset+50>=f.total} onPress={()=>page(offset+50)}>다음 50개</Button></View>}
          </>}
          </>}
      </>;
    }}</Fetch>
  </View>;
}
export function DecisionTrace(props:Launcher){
  const [open,set]=useState(false),[revision,refresh]=useState(0);
  const key=JSON.stringify([props.session.base,props.market,props.symbol,props.decision,props.asOf]);
  return <View style={s.gap}>
    <View style={s.row}><Button secondary onPress={()=>set(!open)}>{open?"판단 추적 닫기":props.symbol?"발행사·자료와 판단 추적":"판단 추적"}</Button>
      {open&&<Button secondary onPress={()=>refresh(x=>x+1)}>다시 조회</Button>}</View>
    <Revision.Provider value={revision}>
      {open&&(props.decision?<Trace key={key} {...props} decision={props.decision}/>:<Browser key={key} {...props}/>)}
    </Revision.Provider>
  </View>;
}
export function OntologyHealth(access:Access){
  const [n,refresh]=useState(0);
  return <Box title="판단 근거 연결">
    <Fetch<Health> key={n} {...access} url={path("ontology-health")}>{h=><>
      <Text style={s.note}>최근 연결 {when(h.stats.lastSync)} · 발행사 {h.stats.issuers} · 상장 종목 {h.stats.listings} · 자료 판 {h.stats.editions} · 후보 연결 누락 {h.stats.candidateCount?h.stats.missingCandidates+'/'+h.stats.candidateCount:'대상 없음'}</Text>
      {!h.markets.length&&<Text style={s.note}>확정 회차 대기</Text>}
      {h.markets.map(m=><Text key={m.market} style={s.body}>{m.market==="KR"?"국내":"미국"} · 원본 색인 {m.indexed}/{m.total} · 전달 검증 {m.verified}/{m.total} · 원본 누락 {m.missing} · 표식 누락 {m.orphans}</Text>)}
    </>}</Fetch>
    <Button secondary onPress={()=>refresh(n+1)}>연결 상태 새로고침</Button>
  </Box>;
}
const s=StyleSheet.create({
  gap:{gap:8},row:{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:8},
  line:{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:8,paddingVertical:6,borderTopWidth:1,borderColor:theme.border},
  name:{color:theme.text,fontSize:14,flexGrow:1,flexShrink:1,flexBasis:180},
  block:{backgroundColor:theme.panel2,borderRadius:7,padding:12,gap:8},
  body:{color:theme.text,fontSize:14,lineHeight:21},em:{color:theme.mint,fontSize:15,fontWeight:"700"},
  note:{color:theme.muted,fontSize:13,lineHeight:20},warn:{color:theme.focus,fontSize:14}
});
