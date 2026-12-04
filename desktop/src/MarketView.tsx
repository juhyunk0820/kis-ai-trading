import React,{useEffect,useRef,useState} from "react";
import {AppState,Linking,Pressable,StyleSheet,Text,TextInput,View} from "react-native";
import {Box,Button} from "./controls";
import {HttpError,request,type Candidate,type Quote,type Session,type Snapshot} from "./connection";

type Stock={market:string;symbol:string;name:string;exchange?:string;quote?:Quote};
type Point={day:string;close:number};
type Detail=Stock&{history:Point[];historyNote:string|null;quote?:Quote};
type Level={level:number;price:number;quantity:number|null};
type Book={asks:Level[];bids:Level[];notice:string|null;asOf:string|null};
type SourceLink={title:string;url:string;date?:string|null};
type Sources={filings:SourceLink[];statements:SourceLink[];links:SourceLink[];news?:SourceLink[];
  metrics:{label:string;value:string}[];source:string;unit:string|null;period:string|null;notice:string|null};
type Props={data:Snapshot;session:Session;busy?:boolean;onApprove:(candidate:Candidate)=>void;onExpired:()=>void};
const fmt=(n:number|null|undefined)=>n!=null && Number.isFinite(n)?n.toLocaleString("ko-KR",{maximumFractionDigits:4}):"—";
const clock=(t?:string|null)=>t && Number.isFinite(Date.parse(t))?new Date(t).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})+" KST":"확인 전";
function Hint({children}:{children:React.ReactNode}) {return <Text style={styles.hint}>{children}</Text>;}
function Sub({children}:{children:string}) {return <Text accessibilityRole="header" style={styles.sub}>{children}</Text>;}
export function IndexTape({quotes}:{quotes:Quote[]}) {
  const indices=quotes.filter(q=>q.currency==="POINT");
  return <View style={styles.tape} accessibilityLabel="주요 지수">{indices.length ? indices.map(q=>
    <View style={styles.index} key={q.symbol}><Text style={styles.light}>{q.name}</Text><Text style={styles.indexPrice}>{fmt(q.price)}</Text><Text style={styles.light}>{q.quality}</Text></View>)
    :<Text style={styles.light}>주요 지수 수신 대기</Text>}</View>;
}
function PriceChart({points,currency}:{points:Point[];currency:string}) {
  const [width,setWidth]=useState(0);
  if(!points.length)return <Hint>조회된 일봉이 없습니다.</Hint>;
  const min=Math.min(...points.map(p=>p.close)), max=Math.max(...points.map(p=>p.close));
  const y=(v:number)=>max===min?50:94-88*(v-min)/(max-min);
  const dx=width/Math.max(1,points.length-1);
  return <View>{points.length>1 && <View accessible accessibilityLabel={"일별 종가 차트, 최저 "+fmt(min)+", 최고 "+fmt(max)} style={styles.plot}
    onLayout={e=>setWidth(e.nativeEvent.layout.width)}>
    {[7,49,93].map(top=><View key={top} style={[styles.grid,{top}]}/>)}
    {width>0 && points.slice(1).map((p,i)=>{
      const leftY=y(points[i].close),rightY=y(p.close),length=Math.hypot(dx,rightY-leftY);
      return <View key={p.day} style={[styles.segment,{width:length,left:(i+.5)*dx-length/2,top:(leftY+rightY)/2-1,
        transform:[{rotate:Math.atan2(rightY-leftY,dx)+"rad"}]}]}/>;
    })}</View>}
    <View style={styles.between}><Hint>{points[0].day}</Hint><Hint>{points.at(-1)?.day}</Hint></View>
    <Hint>최저 {fmt(min)} · 최고 {fmt(max)} · 최근 종가 {fmt(points.at(-1)?.close)} {currency}</Hint></View>;
}
function Links({items,onError}:{items:SourceLink[];onError:(message:string)=>void}) {
  return <>{items.filter(x=>/^https:\/\//i.test(x.url)).map(x=><Pressable key={x.url} accessibilityRole="link" style={styles.linkRow}
    onPress={()=>{void Linking.openURL(x.url).catch(()=>onError("기본 브라우저에서 원문 링크를 열 수 없습니다."));}}>
    <Text style={styles.link}>{x.title}</Text>{x.date?<Hint>{x.date.slice(0,10)}</Hint>:null}</Pressable>)}</>;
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
function StockDetail({data,session,market,symbol,onClose,onExpired}:{data:Snapshot;session:Session;market:string;symbol:string;onClose:()=>void;onExpired:()=>void}) {
  const [detail,setDetail]=useState<Detail|null>(null),[book,setBook]=useState<Book|null>(null),[sources,setSources]=useState<Sources|null>(null);
  const [detailError,setDetailError]=useState(""),[bookError,setBookError]=useState(""),[sourceError,setSourceError]=useState(""),[reload,setReload]=useState(0);
  const path="/api/market/"+market+"/"+encodeURIComponent(symbol);
  const expiry=useRef(onExpired);expiry.current=onExpired;
  const isOpen=data.state?.some(x=>x.key==="session-"+market && (x.value as {phase?:string}).phase==="open");
  function failure(err:unknown,show:(message:string)=>void){
    if(err instanceof HttpError && err.status===401)expiry.current();
    else show(err instanceof Error?err.message:"자료 조회 실패");
  }
  useEffect(()=>{
    let active=true;
    void request<Detail>(session.base,path,session.token).then(x=>{if(active)setDetail(x);})
      .catch(e=>{if(active)failure(e,setDetailError);});
    void request<Sources>(session.base,path+"/sources",session.token).then(x=>{if(active)setSources(x);})
      .catch(e=>{if(active)failure(e,setSourceError);});
    return ()=>{active=false;};
  },[path,session.base,session.token]);
  useEffect(()=>{
    let active=true, timer:ReturnType<typeof setTimeout>|undefined;
    async function read(){
      if(!active)return;
      try{
        const b=await request<Book>(session.base,path+"/book",session.token);
        if(!active)return;
        setBook(b);setBookError("");
        if(b.asOf && isOpen)timer=setTimeout(()=>{if(AppState.currentState==="active")void read();},15000);
      }catch(e){if(active)failure(e,setBookError);}
    }
    void read();
    return ()=>{active=false;if(timer!==undefined)clearTimeout(timer);};
  },[path,reload,session.base,session.token,isOpen]);
  const q=data.quotes.find(x=>x.market===market && x.symbol===symbol) || detail?.quote, currency=market==="KR"?"KRW":"USD";
  const levels=[...new Set([...(book?.asks||[]),...(book?.bids||[])].map(x=>x.level))].sort((a,b)=>a-b);
  return <Box title={detail?.name || symbol}>
    <View style={styles.between}><Text style={styles.price}>{q?fmt(q.price)+" "+currency:"현재가 대기"}</Text><Button secondary onPress={onClose}>상세 닫기</Button></View>
    <Hint>{symbol} · {detail?.exchange || (market==="KR"?"국내":"미국")}{q?" · "+q.quality+" · "+clock(q.sourceTime||q.asOf):""}</Hint>
    <Sub>일별 종가</Sub>{detail?<><PriceChart points={detail.history} currency={currency}/>{detail.historyNote?<Hint>{detail.historyNote}</Hint>:null}</>:<Hint>{detailError || "일봉 조회 중"}</Hint>}
    <View style={styles.between}><Sub>호가</Sub><Button secondary onPress={()=>setReload(v=>v+1)}>호가 새로고침</Button></View>
    {levels.length>0 && <View style={styles.header}>{["단계","매도 호가","매도 잔량","매수 호가","매수 잔량"].map(x=><Text style={styles.cell} key={x}>{x}</Text>)}</View>}
    {levels.map(i=>{const a=book!.asks.find(x=>x.level===i),b=book!.bids.find(x=>x.level===i);
      return <View style={styles.row} key={i}>{[String(i),fmt(a?.price),fmt(a?.quantity),fmt(b?.price),fmt(b?.quantity)].map((v,j)=>
        <Text key={j} style={styles.cell}>{v}</Text>)}</View>;})}
    <Hint>{bookError || book?.notice || (book?.asOf?"KIS 조회 "+clock(book.asOf)+" · "+currency+" / 주":"호가 조회 중")}</Hint>
    {sources?.news?.length ? <><Sub>관련 기사</Sub><Links items={sources.news} onError={setSourceError}/>
      <Links items={[{title:"SBHNews · 기사 제목 원문 · CC BY 4.0",url:"https://creativecommons.org/licenses/by/4.0/"}]} onError={setSourceError}/></>:null}
    <Sub>최근 공시</Sub>{sources?.filings.length?<Links items={sources.filings} onError={setSourceError}/>:<Hint>{sources?"확인된 회사별 공시 목록이 없습니다.":sourceError || "공식 자료 조회 중"}</Hint>}
    <Sub>재무제표</Sub>{sources && <>
      {sources.metrics.map(x=><View style={styles.between} key={x.label}><Text style={styles.text}>{x.label}</Text><Text style={styles.value}>{x.value}</Text></View>)}
      {sources.metrics.length>0?<Hint>{sources.period} 기준 · {sources.unit}</Hint>:null}
      <Links items={sources.statements} onError={setSourceError}/><Hint>{sources.source}</Hint>
      {sources.notice?<Hint>{sources.notice}</Hint>:null}<Links items={sources.links} onError={setSourceError}/></>}
    {sourceError?<Hint>{sourceError}</Hint>:null}
  </Box>;
}
export function MarketView({data,session,busy=false,onApprove,onExpired}:Props) {
  const [market,setMarket]=useState("KR"),[symbol,setSymbol]=useState(""),[term,setTerm]=useState(""),[results,setResults]=useState<Stock[]|null>(null);
  const [message,setMessage]=useState(""),[page,setPage]=useState(0),[count,setCount]=useState(6);
  const requestId=useRef(0);
  useEffect(()=>()=>{++requestId.current;},[]);
  const listed=stockList(data,market), rows=results?.map(x=>({...listed.get(x.symbol),...x}))??[...listed.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol));
  const candidates=data.candidates.filter(x=>x.market===market), start=Math.min(page,Math.max(0,Math.ceil(rows.length/12)-1))*12;
  function clear(){++requestId.current;setTerm("");setResults(null);setPage(0);setMessage("");}
  async function search(){
    const id=++requestId.current;
    if(!term.trim()){clear();return;}
    setMessage("종목 검색 중");
    try{
      const out=await request<{items:Stock[]}>(session.base,"/api/market/"+market+"?q="+encodeURIComponent(term.trim()),session.token);
      if(id!==requestId.current)return;
      setResults(out.items);setPage(0);setMessage("검색 결과 "+out.items.length+"종목"+(out.items.length===30?" · 최대 30개":""));
    }catch(e){if(id!==requestId.current)return;if(e instanceof HttpError && e.status===401)onExpired();else setMessage(e instanceof Error?e.message:"검색 실패");}
  }
  return <View style={styles.stack}>
    <View style={styles.tabs}>{["KR","US"].map(m=><Button key={m} selected={m===market} secondary={m!==market}
      onPress={()=>{clear();setMarket(m);setSymbol("");setCount(6);}}>{m==="KR"?"국내":"해외 · 미국"}</Button>)}</View>
    <View style={styles.tabs}><TextInput accessibilityLabel="종목명 또는 코드" placeholder="종목명 또는 코드" value={term} maxLength={80} onChangeText={setTerm}
      onSubmitEditing={()=>void search()} style={styles.input} placeholderTextColor="#60736c"/>
      <Button onPress={()=>void search()}>검색</Button><Button secondary onPress={clear}>검색 해제</Button></View>
    {message?<Text style={styles.light} accessibilityLiveRegion="polite">{message}</Text>:null}
    {symbol?<StockDetail key={market+"/"+symbol} data={data} session={session} market={market} symbol={symbol} onClose={()=>setSymbol("")} onExpired={onExpired}/>:null}
    <Box title={(market==="KR"?"국내":"미국")+(results?" 종목 검색 결과":" 보유·후보·시세 종목")}>
      {rows.slice(start,start+12).map(x=><Pressable key={x.symbol} accessibilityRole="button" onPress={()=>setSymbol(x.symbol)} style={styles.stock}>
        <View style={styles.flex}><Text style={styles.link}>{x.name}</Text><Hint>{x.symbol}{x.quote?" · "+x.quote.quality+" · "+clock(x.quote.sourceTime||x.quote.asOf):""}</Hint></View>
        <Text style={styles.value}>{x.quote?fmt(x.quote.price)+" "+x.quote.currency:"—"}</Text></Pressable>)}
      {!rows.length?<Hint>{results?"일치하는 종목이 없습니다.":"종목명 또는 코드를 검색해 상세 자료를 볼 수 있습니다."}</Hint>:null}
      {rows.length>12?<View style={styles.tabs}><Button disabled={!start} secondary onPress={()=>setPage(p=>p-1)}>이전</Button>
        <Hint>{start+1}–{Math.min(rows.length,start+12)} / {rows.length}</Hint><Button disabled={start+12>=rows.length} secondary onPress={()=>setPage(p=>p+1)}>다음</Button></View>:null}
    </Box>
    <Box title="장전 판단">{candidates.length ? candidates.slice(0,count).map(c=><View style={styles.candidate} key={c.id}>
      <Pressable accessibilityRole="button" onPress={()=>setSymbol(c.symbol)}><Text style={styles.link}>{c.name || c.symbol}</Text></Pressable>
      <Hint>{c.tradingDate} · {c.side==="buy"?"매수":c.side==="sell"?"매도":c.side}{c.strategyVersion!=null?" · 적용 전략 v"+c.strategyVersion:""}</Hint>
      <Text style={styles.text}>{c.reason}</Text>
      {data.mode==="live" && data.liveEnabled && c.id && ["buy","sell"].includes(c.side) && c.price!=null && c.price>0 && Number.isInteger(c.quantity) && c.quantity>0 ?
        <Button secondary disabled={busy} onPress={()=>onApprove(c)}>실전 주문 조건 검토</Button>:null}</View>):<Hint>이 시장에 저장된 장전 판단이 없습니다.</Hint>}
      {candidates.length>count?<Button secondary onPress={()=>setCount(n=>n+12)}>이전 판단 더 보기</Button>:null}
    </Box>
  </View>;
}
const styles=StyleSheet.create({
  stack:{gap:13},tabs:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:8},flex:{flex:1},
  between:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap"},
  input:{paddingHorizontal:10,paddingVertical:7,minWidth:150,minHeight:36,flex:1,backgroundColor:"#f5faf8",borderRadius:5,color:"#19372f"},
  tape:{flexDirection:"row",flexWrap:"wrap",gap:8,marginVertical:6},index:{minWidth:100,flexGrow:1,padding:10,borderRadius:5,backgroundColor:"#233f49"},
  light:{color:"#d7e9e5",fontSize:13},indexPrice:{color:"#f4faf7",fontSize:19,fontWeight:"700"},
  hint:{fontSize:13,color:"#4c615b"},text:{fontSize:14,color:"#18392e"},value:{fontSize:15,color:"#18392e",fontWeight:"600"},
  sub:{fontSize:16,color:"#1e3b34",fontWeight:"700",marginTop:10},price:{color:"#173c31",fontSize:24,fontWeight:"700"},
  stock:{paddingVertical:8,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:"#bacbc4",flexDirection:"row",alignItems:"center",gap:8},
  link:{color:"#155641",fontWeight:"600",fontSize:14,textDecorationLine:"underline"},linkRow:{paddingVertical:5},
  plot:{height:100,overflow:"hidden",marginTop:8},grid:{position:"absolute",width:"100%",height:1,backgroundColor:"#d1ddd7"},
  segment:{position:"absolute",backgroundColor:"#17705a",height:2},candidate:{gap:4,marginBottom:8},
  header:{flexDirection:"row",backgroundColor:"#d7e7df",paddingVertical:5},row:{flexDirection:"row",paddingVertical:3},
  cell:{flex:1,textAlign:"right",color:"#264039",fontSize:13},
});
