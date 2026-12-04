import React,{useEffect,useMemo,useRef,useState} from "react";
import {AppState,Image,Pressable,StyleSheet,Text,View} from "react-native";
import {fromByteArray} from "base64-js";
import {createPager,intervals,minutes,plot,timeLabel,type ChartPage,type ChartState,type Interval} from "../../web/chart";
import {Button} from "./controls";
import {HttpError,request,type Session} from "./connection";

const empty:ChartState={interval:"1d",loading:true,error:"",newer:false,older:false,page:null};
const price=(v:number)=>v.toLocaleString("ko-KR",{maximumFractionDigits:4});

export function StockChart({session,path,market,isOpen,onExpired}:{session:Session;path:string;market:string;isOpen?:boolean;onExpired:()=>void}){
  const [view,setView]=useState<ChartState>(empty),[width,setWidth]=useState(0),[selected,setSelected]=useState<number|null>(null);
  const gesture=useRef<{start:number;local:number}|null>(null);
  const expiry=useRef(onExpired);expiry.current=onExpired;
  const pager=useMemo(()=>createPager(async(interval,before)=>{
    try{
      return await request<ChartPage>(session.base,path+"/chart?interval="+interval+(before?"&before="+encodeURIComponent(before):""),session.token);
    }catch(e){if(e instanceof HttpError && e.status===401)expiry.current();throw e;}
  },setView),[path,session.base,session.token]);
  useEffect(()=>{pager.select("1d");return ()=>pager.dispose();},[pager]);
  useEffect(()=>{
    if(view.loading || view.newer || isOpen===false)return;
    const t=setTimeout(()=>{if(AppState.currentState==="active")pager.retry();},minutes[view.interval]?30000:75000);
    const sub=AppState.addEventListener("change",state=>{if(state==="active"&&!pager.state().loading)pager.retry();});
    return ()=>{clearTimeout(t);sub.remove();};
  },[pager,view,isOpen]);
  const bars=view.page?.bars;
  const height=width>840?244:174;
  const drawing=useMemo(()=>{
    const result=bars && plot(bars,width,height,selected);
    if(!result)return null;
    // Windows Composition accepts SVG data URLs and draws the complete path/candles in one surface.
    const uri="data:image/svg+xml;base64,"+fromByteArray(Uint8Array.from(result.svg,c=>c.charCodeAt(0)));
    return {...result,source:{uri,width,height,scale:1}};
  },[bars,width,height,selected]);
  const item=bars?.[drawing?.index??0], unit=market==="US"?"USD":"KRW";
  function move(dir:"older"|"newer"|"latest"){
    setSelected(null);pager[dir]();
  }
  return <View style={s.section}>
    <Text accessibilityRole="header" style={s.heading}>가격 차트</Text>
    <View style={s.wrap} accessibilityLabel="봉 간격">{Object.entries(intervals).map(([id,label])=>
      <Pressable key={id} accessibilityRole="button" accessibilityLabel={label+"봉"} accessibilityState={{selected:view.interval===id}}
        onPress={()=>{setSelected(null);pager.select(id as Interval);}} style={[s.interval,id===view.interval&&s.active]}>
        <Text style={[s.intervalText,id===view.interval&&s.activeText]}>{label}</Text>
      </Pressable>)}</View>
    {!!bars?.length && <>
      <View style={s.plotRow}>
        <View accessible accessibilityRole="image" accessibilityLabel={view.interval+" 가격 차트 · "+bars.length+"개"}
          style={[s.plot,{height}]} onLayout={e=>setWidth(Math.max(1,Math.round(e.nativeEvent.layout.width)))}
          onStartShouldSetResponder={()=>true}
          onResponderGrant={e=>{gesture.current={start:e.nativeEvent.pageX,local:e.nativeEvent.locationX};}}
          onResponderTerminationRequest={()=>true}
          onResponderTerminate={()=>{gesture.current=null;}}
          onResponderRelease={e=>{
            const g=gesture.current;
            gesture.current=null;
            if(!g)return;
            const dx=e.nativeEvent.pageX-g.start;
            if(Math.abs(dx)>Math.max(36,width*.12)){move(dx>0?"older":"newer");return;}
            setSelected(Math.max(0,Math.min(bars.length-1,Math.round((bars.length-1)*(g.local+dx)/Math.max(1,width)))));
          }}>
          {drawing && <View pointerEvents="none"><Image accessible={false} source={drawing.source} resizeMode="stretch" style={{width,height}}/></View>}
        </View>
        <View style={s.axis}>{drawing?.guides.map((g,i)=><Text style={s.small} key={i}>{g.label}</Text>)}</View>
      </View>
      <View style={s.dates}><Text style={s.small}>{timeLabel(bars[0].at,view.interval,market)}</Text>
        {width>=650 && bars.length>3 && <Text style={s.small}>{timeLabel(bars[Math.floor((bars.length-1)/2)].at,view.interval,market)}</Text>}
        {bars.length>1 && <Text style={s.small}>{timeLabel(bars[bars.length-1].at,view.interval,market)}</Text>}</View>
      {item && <Text selectable style={s.label}>{timeLabel(item.at,view.interval,market,true)}{minutes[view.interval]?(market==="US"?" 뉴욕":" KST"):""}
        {item.open!=null && item.high!=null && item.low!=null?" · 시 "+price(item.open)+" · 고 "+price(item.high)+" · 저 "+price(item.low):""}
        {" · 종 "+price(item.close)+" "+unit+(item.volume!=null?" · 거래량 "+price(item.volume)+"주":"")}</Text>}
    </>}
    {!bars?.length && <Text style={s.label}>{view.loading?"차트 조회 중":view.error?"차트 조회 대기":"이 구간의 관측 자료가 없습니다."}</Text>}
    <View style={s.wrap}><Button secondary disabled={view.loading||!view.older} onPress={()=>move("older")}>← 이전 구간</Button>
      <Button secondary disabled={view.loading||!view.newer} onPress={()=>move("newer")}>다음 구간 →</Button>
      <Button secondary disabled={view.loading} onPress={()=>move("latest")}>최신 구간</Button></View>
    <Text accessibilityLiveRegion="polite" style={s.small}>{[view.error,view.page?.source,view.page?.notice,
      drawing?.hasCloses?"시가·고가·저가가 없는 구간은 종가선으로 표시합니다.":null].filter(Boolean).join(" · ")}</Text>
  </View>;
}
const s=StyleSheet.create({
  section:{gap:8,minWidth:0}, heading:{fontSize:16,color:"#1e3b34",fontWeight:"700",marginTop:10},
  wrap:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:5},
  interval:{minHeight:32,minWidth:45,alignItems:"center",justifyContent:"center",paddingHorizontal:8,borderRadius:4,backgroundColor:"#e8eeeb"},
  active:{backgroundColor:"#215748"},intervalText:{fontSize:13,color:"#32544a"},activeText:{color:"#fff",fontWeight:"700"},
  plotRow:{flexDirection:"row",gap:8},plot:{flex:1,minWidth:0,overflow:"hidden"},axis:{width:65,justifyContent:"space-between"},
  dates:{flexDirection:"row",justifyContent:"space-between",gap:4,marginRight:73},
  small:{fontSize:12,color:"#51665f"},label:{fontSize:14,color:"#234039"},
});
