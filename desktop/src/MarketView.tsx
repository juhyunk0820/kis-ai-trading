import { theme } from "./theme";
import React,{useEffect,useRef,useState} from "react";
import {AppState,Linking,Pressable,StyleSheet,Text,TextInput,View} from "react-native";
import {Box,Button} from "./controls";
import {DecisionTrace} from "./DecisionTrace";
import {MarketAnalysis} from "./UnifiedDesk";
import type {DeskOpen} from "./desk-state";
import type {Focus} from "../../web/desk-core.js";
import {StockChart} from "./StockChart";
import {bookLabel,watchBook,type Book} from "../../web/chart";
import {HttpError,request,type Candidate,type Quote,type Session,type Snapshot} from "./connection";
import {grade,marks,yearCells,yearHeads,type Health} from "./health-text";

type Stock={market:string;symbol:string;name:string;exchange?:string;quote?:Quote};
type Detail=Stock&{quote?:Quote};
type SourceLink={title:string;url:string;date?:string|null};
type Sources={filings:SourceLink[];statements:SourceLink[];links:SourceLink[];news?:SourceLink[];
  metrics:{label:string;value:string}[];source:string;unit:string|null;period:string|null;notice:string|null};
type Props={data:Snapshot;session:Session;busy?:boolean;onApprove:(candidate:Candidate)=>void;onExpired:()=>void;
  focus?:Focus|null;onFocus?:(f:Focus)=>void;onOpen?:DeskOpen};
const gateNotes:Record<string,string>={
  reduced:"AI 재량 매수 축소 · 최근 매수 성과가 기준 미달이라 수량을 절반으로 줄였습니다.",
  stopped:"AI 재량 매수 정지 · 주문하지 않고 성과 채점용으로만 기록합니다.",
};
const fmt=(n:number|null|undefined)=>n!=null && Number.isFinite(n)?n.toLocaleString("ko-KR",{maximumFractionDigits:4}):"—";
const clock=(t?:string|null)=>t && Number.isFinite(Date.parse(t))?new Date(t).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})+" KST":"확인 전";
function Hint({children}:{children:React.ReactNode}) {return <Text style={styles.hint}>{children}</Text>;}
function Sub({children}:{children:string}) {return <Text accessibilityRole="header" style={styles.sub}>{children}</Text>;}
function Links({items,onError}:{items:SourceLink[];onError:(message:string)=>void}) {
  return <>{items.filter(x=>/^https:\/\//i.test(x.url)).map(x=><Pressable key={x.url} accessibilityRole="link" style={styles.linkRow}
    onPress={()=>{void Linking.openURL(x.url).catch(()=>onError("기본 브라우저에서 원문 링크를 열 수 없습니다."));}}>
    <Text style={styles.link}>{x.title}</Text>{x.date?<Hint>{x.date.slice(0,10)}</Hint>:null}</Pressable>)}</>;
}
const gradeColor={good:theme.mint,mid:theme.focus,low:theme.up};
const stateColor={pass:theme.mint,warn:theme.focus,fail:theme.up,na:theme.muted};
function HealthBlock({health,error}:{health:Health|null;error:string}) {
  const h=health?.health, st=health?.statements;
  if(!health || !h || !st)return <><Sub>재무 체력</Sub><Hint>{health?.notice || error || (health?"재무 자료가 없습니다.":"재무 자료 조회 중")}</Hint></>;
  const g=grade(h.score);
  return <><Sub>재무 체력</Sub>
    <View style={styles.healthHead}>
      <View style={[styles.score,{borderColor:g?gradeColor[g]:theme.border}]}><Text style={[styles.scoreText,{color:g?gradeColor[g]:theme.text}]}>{h.score ?? "—"}</Text><Text style={styles.hint}>/100</Text></View>
      <View style={styles.flex}><View style={styles.tabs}>{h.groups.map(x=><Text key={x.group} style={styles.chip}>{x.group} {x.score ?? "—"}</Text>)}</View><Hint>{health.note}</Hint></View>
    </View>
    {h.checks.map(c=><View key={c.group+c.label} style={styles.check}>
      <Text style={[styles.mark,{color:stateColor[c.state]}]}>{marks[c.state]}</Text>
      <View style={styles.flex}><View style={styles.between}><Text style={styles.text}>{c.group} · {c.label}</Text><Text style={styles.value}>{c.value}</Text></View><Hint>{c.rule}</Hint></View>
    </View>)}
    <View style={styles.header}>{yearHeads.map(x=><Text style={styles.cell} key={x}>{x}</Text>)}</View>
    {st.years.map(y=><View style={styles.row} key={y.year}>{yearCells(y,st.unit).map((v,j)=><Text key={j} style={styles.cell}>{v}</Text>)}</View>)}
    <Hint>{st.source} · {st.basis} · 수집 {clock(health.fetchedAt)}</Hint></>;
}
function stockList(data:Snapshot,market:string) {
  const rows=new Map<string,Stock>();
  for(const x of [...data.holdings,...data.candidates,...data.quotes]){
    if(x.market!==market || ("currency" in x && x.currency==="POINT"))continue;
    const existing=rows.get(x.symbol);
    rows.set(x.symbol,{market,symbol:x.symbol,name:x.name && x.name!==x.symbol?x.name:existing?.name || x.symbol,
      quote:"quality" in x ? x : existing?.quote});
  }
  return rows;
}
const quoteTimes=(q:Quote)=>[q.quality,q.sourceTime?"시세 기준 "+clock(q.sourceTime):"",q.asOf?"수신 "+clock(q.asOf):""].filter(Boolean).join(" · ");
type StockProps=Pick<Props,"data"|"session"|"focus"|"onOpen"|"onFocus"|"onExpired">&{market:string;symbol:string;onClose:()=>void};
function StockDetail({data,session,market,symbol,focus,onOpen,onFocus,onClose,onExpired}:StockProps) {
  const [wide,setWide]=useState(false);
  const [detail,setDetail]=useState<Detail|null>(null),[book,setBook]=useState<Book|null>(null),[sources,setSources]=useState<Sources|null>(null);
  const [health,setHealth]=useState<Health|null>(null),[healthError,setHealthError]=useState("");
  const [detailError,setDetailError]=useState(""),[bookError,setBookError]=useState(""),[sourceError,setSourceError]=useState("");
  const path="/api/market/"+market+"/"+encodeURIComponent(symbol);
  const expiry=useRef(onExpired);expiry.current=onExpired;
  const phase=data.state?.find(x=>x.key==="session-"+market)?.value as {phase?:string}|undefined;
  const isOpen=phase?.phase?phase.phase==="open":undefined;
  const opened=useRef(isOpen);opened.current=isOpen;
  const watcher=useRef<ReturnType<typeof watchBook>|null>(null);
  function failure(err:unknown,show:(message:string)=>void){
    if(err instanceof HttpError && err.status===401)expiry.current();
    else show(err instanceof Error?err.message:"자료 조회 실패");
  }
  useEffect(()=>{
    let active=true;
    void request<Detail>(session.base,path+"?history=0",session.token).then(x=>{
      if(!active)return;
      if(x.market===market&&x.symbol===symbol)setDetail(x);
      else setDetailError("선택한 종목의 자료를 확인하지 못했습니다.");
    })
      .catch(e=>{if(active)failure(e,setDetailError);});
    void request<Sources>(session.base,path+"/sources",session.token).then(x=>{if(active)setSources(x);})
      .catch(e=>{if(active)failure(e,setSourceError);});
    setHealth(null);setHealthError("");
    void request<Health>(session.base,path+"/health",session.token).then(x=>{if(active)setHealth(x);})
      .catch(e=>{if(active)failure(e,setHealthError);});
    return ()=>{active=false;};
  },[path,session.base,session.token]);
  useEffect(()=>{
    const bookWatch=watchBook(async()=>{
      try{return await request<Book>(session.base,path+"/book",session.token);}
      catch(e){if(watcher.current===bookWatch&&e instanceof HttpError && e.status===401)expiry.current();throw e;}
    },(b,error)=>{setBook(b);setBookError(error);},()=>opened.current);
    watcher.current=bookWatch;
    bookWatch.active(AppState.currentState!=="background" && AppState.currentState!=="inactive");
    const sub=AppState.addEventListener("change",state=>bookWatch.active(state==="active"));
    return ()=>{watcher.current=null;sub.remove();bookWatch.dispose();};
  },[path,session.base,session.token]);
  useEffect(()=>{if(isOpen===true)void watcher.current?.refresh();},[isOpen]);
  const current=data.quotes.find(x=>x.market===market && x.symbol===symbol && x.currency!=="POINT");
  const q=!current || (detail?.quote && Date.parse(detail.quote.asOf)>Date.parse(current.asOf)) ? detail?.quote : current;
  const currency=market==="KR"?"KRW":"USD";
  const levels=[...new Set([...(book?.asks||[]),...(book?.bids||[])].map(x=>x.level))].sort((a,b)=>a-b);
  return <Box title={detail?.name || symbol}>
    <View style={styles.between}>
      <Text style={styles.price}>{q?fmt(q.price)+" "+currency:"현재가 대기"}</Text>
      <View style={styles.tabs}>
        {focus?.market===market&&focus.symbol===symbol&&onOpen&&
          <Button onPress={()=>onOpen("포트폴리오",focus)}>종목 성과</Button>}
        <Button secondary onPress={onClose}>상세 닫기</Button>
      </View>
    </View>
    <Hint>{symbol} · {detail?.exchange || (market==="KR"?"국내":"미국")}{q?" · "+quoteTimes(q):""}</Hint>
    {detailError?<Hint>{detailError}</Hint>:null}
    <View onLayout={e=>setWide(e.nativeEvent.layout.width>=1050)} style={wide?styles.split:styles.stack}>
      <View style={wide?styles.flex:undefined}>
        <StockChart session={session} path={path} market={market} isOpen={isOpen} onExpired={onExpired}/>
      </View>
      <View style={wide?styles.book:undefined}>
    <View style={styles.between}><Sub>호가</Sub><Button secondary onPress={()=>void watcher.current?.refresh()}>호가 새로고침</Button></View>
    {levels.length>0 && <View style={styles.header}>{["단계","매도 호가","매도 잔량","매수 호가","매수 잔량"].map(x=><Text style={styles.cell} key={x}>{x}</Text>)}</View>}
    {levels.map(i=>{const a=book!.asks.find(x=>x.level===i),b=book!.bids.find(x=>x.level===i);
      return <View style={styles.row} key={i}>{[String(i),fmt(a?.price),fmt(a?.quantity),fmt(b?.price),fmt(b?.quantity)].map((v,j)=>
        <Text key={j} style={styles.cell}>{v}</Text>)}</View>;})}
    <Hint>{[bookError,book?.notice,book?.asOf?bookLabel(book)+" "+clock(book.asOf)+" · "+currency+" / 주":null].filter(Boolean).join(" · ") || "호가 조회 중"}</Hint>
      </View>
    </View>
    {focus?.market===market&&focus.symbol===symbol&&onOpen&&onFocus&&
      <MarketAnalysis data={data} session={session} focus={focus} onOpen={onOpen} onFocus={onFocus} onExpired={onExpired}/>}
    {data.canManageStrategy===true&&data.mode!=="live"&&<DecisionTrace session={session} onExpired={onExpired} market={market} symbol={symbol}/>}
    {sources?.news?.length ? <><Sub>관련 기사</Sub><Links items={sources.news} onError={setSourceError}/>
      <Links items={[{title:"SBHNews · 기사 제목 원문 · CC BY 4.0",url:"https://creativecommons.org/licenses/by/4.0/"}]} onError={setSourceError}/></>:null}
    <Sub>최근 공시</Sub>{sources?.filings.length?<Links items={sources.filings} onError={setSourceError}/>:<Hint>{sources?"확인된 회사별 공시 목록이 없습니다.":sourceError || "공식 자료 조회 중"}</Hint>}
    <Sub>재무제표</Sub>{sources && <>
      {sources.metrics.map(x=><View style={styles.between} key={x.label}><Text style={styles.text}>{x.label}</Text><Text style={styles.value}>{x.value}</Text></View>)}
      {sources.metrics.length>0?<Hint>{sources.period} 기준 · {sources.unit}</Hint>:null}
      <Links items={sources.statements} onError={setSourceError}/><Hint>{sources.source}</Hint>
      {sources.notice?<Hint>{sources.notice}</Hint>:null}<Links items={sources.links} onError={setSourceError}/></>}
    {sourceError?<Hint>{sourceError}</Hint>:null}
    <HealthBlock health={health} error={healthError}/>
  </Box>;
}
export function MarketView({data,session,busy=false,onApprove,onExpired,focus,onFocus,onOpen}:Props) {
  const [wide,setWide]=useState(false);
  const [localMarket,setMarket]=useState<Focus["market"]>("KR"),[localSymbol,setSymbol]=useState("");
  const market=focus?.market??localMarket;
  const day=data.automation?.markets.find(m=>m.market===market)?.day;
  const symbol=focus?focus.symbol??"":onFocus&&day?"":localSymbol;
  const [term,setTerm]=useState(""),[results,setResults]=useState<Stock[]|null>(null);
  const [message,setMessage]=useState(""),[page,setPage]=useState(0),[count,setCount]=useState(6);
  const requestId=useRef(0);
  useEffect(()=>{clear();setCount(6);return ()=>{++requestId.current;};},[market,session.base,session.token]);
  const listed=stockList(data,market), rows=results?.map(x=>({...listed.get(x.symbol),...x}))??[...listed.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol));
  const candidates=data.candidates.filter(x=>x.market===market), start=Math.min(page,Math.max(0,Math.ceil(rows.length/12)-1))*12;
  function clear(){++requestId.current;setTerm("");setResults(null);setPage(0);setMessage("");}
  function choose(m:Focus["market"],stock?:Stock,candidate?:Candidate){
    const nextDay=candidate?.tradingDate??data.automation?.markets.find(x=>x.market===m)?.day;
    setMarket(m);setSymbol(stock?.symbol??"");
    if(nextDay)onFocus?.({market:m,day:nextDay,symbol:stock?.symbol,name:stock?.name,candidateId:candidate?.id});
  }
  async function search(){
    const id=++requestId.current;
    if(!term.trim()){clear();return;}
    if(symbol)choose(market);
    setMessage("종목 검색 중");
    try{
      const out=await request<{items:Stock[]}>(session.base,"/api/market/"+market+"?q="+encodeURIComponent(term.trim()),session.token);
      if(id!==requestId.current)return;
      setResults(out.items);setPage(0);setMessage("검색 결과 "+out.items.length+"종목"+(out.items.length===30?" · 최대 30개":""));
    }catch(e){if(id!==requestId.current)return;if(e instanceof HttpError && e.status===401)onExpired();else setMessage(e instanceof Error?e.message:"검색 실패");}
  }
  const split=wide&&!!symbol;
  return <View style={styles.stack} onLayout={event=>setWide(event.nativeEvent.layout.width>=860)}>
    <View style={styles.tabs}>{(["KR","US"] as const).map(m=><Button key={m} selected={m===market} secondary={m!==market}
      onPress={()=>{if(m!==market){clear();choose(m);}}}>{m==="KR"?"국내":"해외 · 미국"}</Button>)}</View>
    <View style={styles.tabs}><TextInput accessibilityLabel="종목명 또는 코드" placeholder="종목명 또는 코드" value={term} maxLength={80}
      onChangeText={text=>{++requestId.current;setTerm(text);setResults(null);setMessage("");setPage(0);}}
      onSubmitEditing={()=>void search()} style={styles.input} placeholderTextColor={theme.muted}/>
      <Button onPress={()=>void search()}>검색</Button><Button secondary onPress={clear}>검색 해제</Button></View>
    {message?<Text style={styles.light} accessibilityLiveRegion="polite">{message}</Text>:null}
    <View style={split?styles.stockSplit:styles.stack}>
    {symbol?<View style={split?styles.flex:undefined}>
      <StockDetail key={market+"/"+symbol} data={data} session={session} market={market} symbol={symbol}
        focus={focus} onFocus={onFocus} onOpen={onOpen} onClose={()=>choose(market)} onExpired={onExpired}/>
    </View>:null}
    <View style={[styles.stack,split&&styles.stockList]}>
    <Box title={(market==="KR"?"국내":"미국")+(results?" 종목 검색 결과":" 보유·후보·시세 종목")}>
      {rows.slice(start,start+12).map(x=><Pressable key={x.symbol} accessibilityRole="button" onPress={()=>choose(market,x)}
        accessibilityState={{selected:x.symbol===symbol}} style={[styles.stock,x.symbol===symbol&&styles.selectedStock]}>
        <View style={styles.flex}><Text style={styles.link}>{x.name}</Text><Hint>{x.symbol}{x.quote?" · "+quoteTimes(x.quote):""}</Hint></View>
        <Text style={styles.value}>{x.quote?fmt(x.quote.price)+" "+x.quote.currency:"—"}</Text></Pressable>)}
      {!rows.length?<Hint>{results?"일치하는 종목이 없습니다.":"종목명 또는 코드를 검색해 상세 자료를 볼 수 있습니다."}</Hint>:null}
      {rows.length>12?<View style={styles.tabs}><Button disabled={!start} secondary onPress={()=>setPage(p=>p-1)}>이전</Button>
        <Hint>{start+1}–{Math.min(rows.length,start+12)} / {rows.length}</Hint><Button disabled={start+12>=rows.length} secondary onPress={()=>setPage(p=>p+1)}>다음</Button></View>:null}
    </Box>
    <Box title="장전 판단">{candidates.length ? candidates.slice(0,count).map(c=><View style={styles.candidate} key={c.id}>
      <Pressable accessibilityRole="button" onPress={()=>choose(market,c,c)}><Text style={styles.link}>{c.name || c.symbol}</Text></Pressable>
      <Hint>{c.proposal?.status==="pending"?"제안 · ":c.orderClass==="autonomous"?"자율 · ":c.orderClass==="directed"?"지시 · ":""}{c.source==="adopted"?(c.strategyName||"채택 전략")+" · ":c.source==="preopen"?"장전 AI · ":""}{c.tradingDate} · {c.side==="buy"?"매수":c.side==="sell"?"매도":c.side}{c.strategyVersion!=null?" · 적용 전략 v"+c.strategyVersion:""}</Hint>
      {c.proposal?.status==="pending"?<Hint>위임 한도 초과 · {c.proposal.reason} 운영·계좌의 자율 주문 제안에서 확인합니다.</Hint>:null}
      <Text style={styles.text}>{c.reason}</Text>
      {c.feedbackNote?<Hint>반영한 피드백 · {c.feedbackNote}</Hint>:null}
      {c.aiGate&&gateNotes[c.aiGate]?<Hint>{gateNotes[c.aiGate]}</Hint>:null}
      {data.mode==="live" && data.liveEnabled && c.id && c.proposal?.status!=="pending" && !(data.autonomousLive && c.orderClass==="autonomous") && ["buy","sell"].includes(c.side) && c.price!=null && c.price>0 && Number.isInteger(c.quantity) && c.quantity>0 && !(c.side==="buy" && c.aiGate==="stopped") ?
        <Button secondary disabled={busy} onPress={()=>onApprove(c)}>실전 주문 조건 검토</Button>:null}</View>):<Hint>이 시장에 저장된 장전 판단이 없습니다.</Hint>}
      {candidates.length>count?<Button secondary onPress={()=>setCount(n=>n+12)}>이전 판단 더 보기</Button>:null}
    </Box>
    </View></View>
  </View>;
}
const styles=StyleSheet.create({
  stockSplit:{flexDirection:"row-reverse",alignItems:"flex-start",gap:14},
  stockList:{width:"27%",minWidth:263,maxWidth:370},
  selectedStock:{borderRadius:7,paddingHorizontal:7,backgroundColor:theme.selected},
  split:{flexDirection:"row",alignItems:"flex-start",gap:18},book:{width:"34%",minWidth:340,gap:7},
  stack:{gap:13},tabs:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:8},flex:{flex:1},
  between:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap"},
  input:{paddingHorizontal:10,paddingVertical:7,minWidth:150,minHeight:36,flex:1,backgroundColor:theme.field,borderWidth:1,borderColor:theme.fieldBorder,borderRadius:5,color:theme.text},
  light:{color:theme.muted,fontSize:13},
  hint:{fontSize:13,color:theme.muted},text:{fontSize:14,color:theme.text},value:{fontSize:15,color:theme.text,fontWeight:"600"},
  sub:{fontSize:16,color:theme.text,fontWeight:"700",marginTop:10},price:{color:theme.text,fontSize:24,fontWeight:"700"},
  stock:{paddingVertical:8,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:theme.border,flexDirection:"row",alignItems:"center",gap:8},
  link:{color:theme.mint,fontWeight:"600",fontSize:14,textDecorationLine:"underline"},linkRow:{paddingVertical:5},
  candidate:{gap:4,marginBottom:8},
  header:{flexDirection:"row",backgroundColor:theme.button,paddingVertical:5},row:{flexDirection:"row",paddingVertical:3},
  cell:{flex:1,textAlign:"right",color:theme.text,fontSize:13},
  healthHead:{flexDirection:"row",alignItems:"center",gap:14,marginVertical:6},
  score:{flexDirection:"row",alignItems:"baseline",borderWidth:2,borderRadius:8,paddingHorizontal:12,paddingVertical:6},
  scoreText:{fontSize:28,fontWeight:"700"},
  chip:{color:theme.text,fontSize:13,backgroundColor:theme.panel2,borderRadius:10,paddingHorizontal:9,paddingVertical:3},
  check:{flexDirection:"row",gap:8,paddingVertical:5,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:theme.border},
  mark:{fontSize:15,fontWeight:"700",width:18,textAlign:"center"},
});
