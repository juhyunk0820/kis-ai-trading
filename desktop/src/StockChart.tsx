import { theme } from "./theme";
import React,{useEffect,useMemo,useRef,useState} from "react";
import {AccessibilityInfo,Animated,AppState,Easing,Image,Pressable,StyleSheet,Text,View} from "react-native";
import {fromByteArray} from "base64-js";
import {createPager,intervals,minutes,plot,timeLabel,type Bar,type ChartPage,type ChartState,type Interval} from "../../web/chart";
import {Button} from "./controls";
import {HttpError,request,type Session} from "./connection";

const empty:ChartState={interval:"1d",loading:true,error:"",newer:false,older:false,page:null};
const digits=new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
const price=(v:number|null)=>v==null?"—":digits.format(v);
const metrics=[["시가","open"],["고가","high"],["저가","low"],["종가","close"],["거래량","volume"]] as const;
function BarTooltip({bar,interval,market,left,top,width}:{bar:Bar;interval:Interval;market:string;left:number;top:number;width:number}){
  return <View pointerEvents="none" style={[s.tooltip,{left,top,width}]}>
    <Text style={s.tooltipDate}>{timeLabel(bar.at,interval,market,true)}{minutes[interval]?(market==="US"?" 뉴욕":" KST"):""}</Text>
    {metrics.map(([label,key])=><View key={key} style={s.metric}>
      <Text style={s.metricLabel}>{label}</Text><Text style={s.metricValue}>{price(bar[key])}{bar[key]!=null?(key==="volume"?"주":market==="US"?" USD":"원"):""}</Text>
    </View>)}
  </View>;
}

export function StockChart({session,path,market,isOpen,onExpired}:{session:Session;path:string;market:string;isOpen?:boolean;onExpired:()=>void}){
  const [view,setView]=useState<ChartState>(empty),[width,setWidth]=useState(0),[selected,setSelected]=useState<string|null>(null);
  const [focused,setFocused]=useState(false);
  const gesture=useRef<{start:number;local:number}|null>(null);
  const touchedCenter=useRef<number|null>(null);
  const expiry=useRef(onExpired);expiry.current=onExpired;
  const pager=useMemo(()=>createPager(async(interval,before)=>{
    try{
      return await request<ChartPage>(session.base,path+"/chart?interval="+interval+(before?"&before="+encodeURIComponent(before):""),session.token);
    }catch(e){if(e instanceof HttpError && e.status===401)expiry.current();throw e;}
  },setView),[path,session.base,session.token]);
  useEffect(()=>{
    pager.active(AppState.currentState!=="background" && AppState.currentState!=="inactive");
    void pager.select("1d");
    const sub=AppState.addEventListener("change",state=>pager.active(state==="active"));
    return ()=>{sub.remove();pager.dispose();};
  },[pager]);
  useEffect(()=>{
    if(view.loading || view.newer || isOpen===false)return;
    const t=setTimeout(()=>{if(AppState.currentState==="active")pager.retry();},minutes[view.interval]?30000:75000);
    const sub=AppState.addEventListener("change",state=>{if(state==="active"&&!pager.state().loading)pager.retry();});
    return ()=>{clearTimeout(t);sub.remove();};
  },[pager,view,isOpen]);
  const bars=view.page?.bars;
  const height=width>840?244:190;
  const drawing=useMemo(()=>{
    const result=bars && plot(bars,width,height,null,view.interval,theme.panel);
    if(!result)return null;
    // Windows Composition accepts SVG data URLs and draws the complete path/candles in one surface.
    const uri="data:image/svg+xml;base64,"+fromByteArray(Uint8Array.from(result.svg,c=>c.charCodeAt(0)));
    return {...result,source:{uri,width,height,scale:1}};
  },[bars,width,height,view.interval]);
  // Interval or symbol changes slide the new candles in, like the web chart's reveal; refreshes stay still.
  const motion=useRef(new Animated.Value(1)).current;
  const shown=useRef<string>("");
  useEffect(()=>{
    const key=path+":"+view.interval;
    if(!drawing || shown.current===key)return;
    shown.current=key;
    let active=true;
    void AccessibilityInfo.isReduceMotionEnabled().then(still=>{
      if(!active||still)return;
      motion.setValue(0);
      Animated.timing(motion,{toValue:1,duration:360,easing:Easing.out(Easing.cubic),useNativeDriver:true}).start();
    }).catch(()=>{});
    return ()=>{active=false;};
  },[drawing,path,view.interval,motion]);
  // A Windows mouse crossing a band's boundary generates one enter/leave. The renderer
  // keeps the candle bitmap and hit regions intact as the cursor moves across the plot.
  const hitRegions=useMemo(()=>drawing && bars?.map((bar,i)=>{
    const center=drawing.points[i].x;
    const mouse={
      onMouseEnter:()=>{if(!gesture.current)setSelected(bar.at);},
      onMouseLeave:()=>{if(!gesture.current)setSelected(current=>current===bar.at?null:current);},
    };
    return <View key={bar.at} accessible={false} collapsable={false} pointerEvents="box-only" {...mouse}
      onStartShouldSetResponder={()=>{touchedCenter.current=center;return false;}}
      style={[s.hitBand,{left:center-drawing.step/2,width:drawing.step}]}/>;
  }),[bars,drawing]);
  const index=selected && bars ? bars.findIndex(bar=>bar.at===selected) : -1;
  const point=index>=0?drawing?.points[index]:undefined;
  const item=bars?.[index>=0?index:bars.length-1],unit=market==="US"?"USD":"KRW";
  const tooltipWidth=Math.max(0,Math.min(180,width-8));
  function inspectAt(x:number) {
    const i=drawing?.indexAt(x);
    setSelected(i!=null && bars ? bars[i].at:null);
  }
  const keyboard={
    focusable:true, keyDownEvents:[{code:"ArrowLeft"},{code:"ArrowRight"},{code:"Escape"}],
    onKeyDown:({nativeEvent:{key}}:{nativeEvent:{key:string}})=>{
      if(!bars?.length)return;
      if(key==="Escape"){setSelected(null);return;}
      if(key==="ArrowLeft" || key==="ArrowRight"){
        const next=(index<0 ? bars.length-1:index)+(key==="ArrowRight"?1:-1);
        setSelected(bars[Math.min(bars.length-1,Math.max(0,next))].at);
      }
    }
  };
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
        <View accessible accessibilityRole="image" accessibilityLabel={intervals[view.interval]+"봉 가격 차트 · "+bars.length+"개"}
          accessibilityHint="마우스를 움직이거나 왼쪽·오른쪽 방향키로 봉 정보를 확인하세요."
          {...keyboard} onFocus={()=>setFocused(true)} onBlur={()=>{setFocused(false);setSelected(null);}}
          style={[s.plot,{height}]} onLayout={e=>setWidth(Math.max(1,Math.round(e.nativeEvent.layout.width)))}
          onStartShouldSetResponderCapture={()=>{touchedCenter.current=null;return false;}}
          onStartShouldSetResponder={()=>true}
          onResponderGrant={e=>{gesture.current={start:e.nativeEvent.pageX,local:touchedCenter.current??e.nativeEvent.locationX};}}
          onResponderTerminationRequest={()=>true}
          onResponderTerminate={()=>{gesture.current=null;}}
          onResponderRelease={e=>{
            const g=gesture.current;
            gesture.current=null;
            if(!g)return;
            const dx=e.nativeEvent.pageX-g.start;
            if(Math.abs(dx)>Math.max(36,width*.12)){move(dx>0?"older":"newer");return;}
            inspectAt(g.local+dx);
          }}>
          {drawing && <Animated.View pointerEvents="none" style={{opacity:motion.interpolate({inputRange:[0,1],outputRange:[0.2,1]}),
            transform:[{translateX:motion.interpolate({inputRange:[0,1],outputRange:[18,0]})}]}}>
            <Image accessible={false} source={drawing.source} resizeMode="stretch" style={{width,height}}/></Animated.View>}
          {hitRegions}
          {focused && <View pointerEvents="none" style={s.focusRing}/>}
          {point && item && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[s.hairV,{left:point.x}]} /><View style={[s.hairH,{top:point.y}]} />
            <View style={[s.dot,{left:point.x-3.5,top:point.y-3.5}]} />
            {width>=195 && <BarTooltip bar={item} market={market} interval={view.interval} width={tooltipWidth}
              left={Math.max(4,Math.min(width-tooltipWidth-4,point.x+tooltipWidth+16>width ? point.x-tooltipWidth-12:point.x+12))}
              top={Math.max(4,Math.min(height-142,point.y-50))} />}
          </View>}
        </View>
        <View style={s.axis}>{drawing?.guides.map((g,i)=><Text style={[s.small,s.tickPrice,{top:Math.max(0,Math.min(height-16,g.y-8))}]} key={i}>{g.label}</Text>)}</View>
      </View>
      <View style={s.dates}>{drawing?.ticks.map(i=>{
        const labelWidth=Math.min(100,width),left=Math.max(0,Math.min(width-labelWidth,drawing.points[i].x-labelWidth/2));
        return <Text key={bars[i].at} numberOfLines={1} style={[s.small,s.tickDate,{left,width:labelWidth,
          textAlign:left===0?"left":left+labelWidth===width?"right":"center"}]}>{timeLabel(bars[i].at,view.interval,market)}</Text>;
      })}</View>
      {item && <Text selectable style={s.label}>{timeLabel(item.at,view.interval,market,true)}{minutes[view.interval]?(market==="US"?" 뉴욕":" KST"):""}
        {item.open!=null && item.high!=null && item.low!=null?" · 시 "+price(item.open)+" · 고 "+price(item.high)+" · 저 "+price(item.low):""}
        {" · 종 "+price(item.close)+" "+unit+(item.volume!=null?" · 거래량 "+price(item.volume)+"주":"")}</Text>}
    </>}
    {!bars?.length && <Text style={s.label}>{view.loading||view.page?.refreshAfterMs?"차트 조회 중":view.error?"차트 조회 대기":"이 구간의 관측 자료가 없습니다."}</Text>}
    <View style={s.wrap}><Button secondary disabled={view.loading||!view.older} onPress={()=>move("older")}>← 이전 구간</Button>
      <Button secondary disabled={view.loading||!view.newer} onPress={()=>move("newer")}>다음 구간 →</Button>
      <Button secondary disabled={view.loading} onPress={()=>move("latest")}>최신 구간</Button></View>
    <Text accessibilityLiveRegion="polite" style={s.small}>{[view.error,view.page?.source,view.page?.notice,
      drawing?.hasCloses?"시가·고가·저가가 없는 구간은 종가선으로 표시합니다.":null].filter(Boolean).join(" · ")}</Text>
  </View>;
}
const s=StyleSheet.create({
  section:{gap:8,minWidth:0}, heading:{fontSize:16,color:theme.text,fontWeight:"700",marginTop:10},
  wrap:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:5},
  interval:{minHeight:32,minWidth:45,alignItems:"center",justifyContent:"center",paddingHorizontal:8,borderRadius:4,backgroundColor:theme.button},
  active:{backgroundColor:theme.mint},intervalText:{fontSize:13,color:theme.buttonText},activeText:{color:theme.onMint,fontWeight:"700"},
  plotRow:{flexDirection:"row",gap:8},plot:{flex:1,minWidth:0,overflow:"hidden",backgroundColor:theme.panel},axis:{width:76},
  tickPrice:{position:"absolute",width:"100%",textAlign:"right"},
  hitBand:{position:"absolute",top:0,bottom:0},
  dates:{height:17,marginRight:84},tickDate:{position:"absolute"},
  focusRing:{...StyleSheet.absoluteFillObject,borderColor:theme.focus,borderWidth:1},
  hairV:{position:"absolute",top:0,bottom:0,width:1,backgroundColor:theme.fieldBorder},hairH:{position:"absolute",height:1,left:0,right:0,backgroundColor:theme.fieldBorder},
  dot:{position:"absolute",borderWidth:1,borderColor:theme.text,width:7,height:7,borderRadius:4,backgroundColor:theme.mint},
  tooltip:{position:"absolute",backgroundColor:theme.nav,borderWidth:1,borderColor:theme.fieldBorder,borderRadius:6,paddingVertical:7,paddingHorizontal:10,gap:2},
  tooltipDate:{fontSize:12,lineHeight:18,fontWeight:"700",color:theme.text,marginBottom:2},metric:{flexDirection:"row",justifyContent:"space-between",gap:4},
  metricLabel:{fontSize:12,lineHeight:16,color:theme.muted},metricValue:{fontSize:12,lineHeight:16,color:theme.text,fontVariant:["tabular-nums"]},
  small:{fontSize:12,color:theme.muted},label:{fontSize:14,color:theme.text},
});
