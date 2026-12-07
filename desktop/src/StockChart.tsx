import { theme } from "./theme";
import React,{memo,useCallback,useEffect,useMemo,useReducer,useRef,useState} from "react";
import {AccessibilityInfo,Animated,AppState,Easing,Pressable,StyleSheet,Text,View} from "react-native";
import {clampView,candleColor,createSeries,ease,glide,indexAtX,initialView,intervals,minutes,palette,panView,priceRange,priceTicks,
  timeLabel,timeTicks,visibleRange,whole,zoomView,type Bar,type ChartPage,type Interval,type Range,type SeriesState,type View as ChartView} from "../../web/chart";
import {HttpError,request,type Session} from "./connection";

/*
 * One continuous chart instead of pages. The loaded history is laid out once in a layer whose
 * position comes from a transform (pan, zoom between relayouts, price autoscale), so moving the
 * chart only changes a few numbers per frame. Older history is prepended as the view approaches
 * it, and the price scale eases toward the visible range instead of snapping.
 */
type Layer={bars:Bar[];dFrom:number;dTo:number;spacing:number;ref:Range;width:number};
type Frame={key:string;view:ChartView;range:Range|null};
const emptySeries:SeriesState={interval:"1d",bars:[],loading:true,loadingOlder:false,hasOlder:false,error:"",source:"",notice:"",refreshAfterMs:0};
const digits=new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
const one=new Intl.NumberFormat("ko-KR",{maximumFractionDigits:1});
const compact=(v:number)=>v>=1e8?one.format(v/1e8)+"억":v>=1e4?one.format(v/1e4)+"만":one.format(v);
const fmt=(v:number|null|undefined)=>v==null||!Number.isFinite(v)?"—":digits.format(v);
const axisWidth=78, dateHeight=22;
const raf:(fn:(t:number)=>void)=>unknown=typeof requestAnimationFrame==="function"?requestAnimationFrame:fn=>setTimeout(()=>fn(Date.now()),16);

function priceDigits(v:number){
  const a=Math.abs(v);
  return new Intl.NumberFormat("ko-KR",{maximumFractionDigits:a>=1000?0:a>=10?2:4}).format(v);
}

// The candles, wicks and volume bars of one layout. Re-rendered only when the window of bars,
// the base spacing or the reference price range changes, never on plain movement.
const Candles=memo(function Candles({layer,priceH,volH,kind}:{layer:Layer;priceH:number;volH:number;kind:"price"|"volume"}){
  const {bars,dFrom,dTo,spacing,ref}=layer, n=bars.length;
  const k=priceH/Math.max(1e-9,ref.top-ref.bottom), y=(p:number)=>(ref.top-p)*k;
  const kv=volH*0.92/Math.max(1,ref.volume);
  const body=Math.max(1,Math.min(spacing*0.7,26));
  const price:React.ReactElement[]=[], volume:React.ReactElement[]=[];
  for(let d=dFrom;d<=dTo;d++){
    const i=n-1-d, b=bars[i];
    if(!b)continue;
    const cx=-(d+0.5)*spacing, color=candleColor(b,bars[i-1]);
    if(kind==="price" && whole(b)){
      const hi=y(b.high!), lo=y(b.low!), top=Math.min(y(b.open!),y(b.close)), h=Math.max(1,Math.abs(y(b.open!)-y(b.close)));
      if(spacing>=3)price.push(<View key={"w"+b.at} style={{position:"absolute",left:cx-0.5,width:1,top:hi,height:Math.max(1,lo-hi),backgroundColor:color}}/>);
      price.push(<View key={"b"+b.at} style={{position:"absolute",left:cx-body/2,width:body,top:spacing>=3?top:hi,height:spacing>=3?h:Math.max(1,lo-hi),backgroundColor:color,borderRadius:body>=6?1:0}}/>);
    }else if(kind==="price"){
      price.push(<View key={"c"+b.at} style={{position:"absolute",left:cx-Math.max(1.5,body/2),width:Math.max(3,body),top:y(b.close)-1.5,height:3,borderRadius:1.5,backgroundColor:palette.line}}/>);
    }
    if(kind==="volume" && b.volume!=null && b.volume>0){
      const h=Math.max(1,b.volume*kv);
      volume.push(<View key={"v"+b.at} style={{position:"absolute",left:cx-body/2,width:body,top:volH-h,height:h,
        backgroundColor:color===palette.down?palette.downVolume:palette.upVolume}}/>);
    }
  }
  return <>{kind==="price"?price:volume}</>;
});

export function StockChart({session,path,market,isOpen,onExpired}:{session:Session;path:string;market:string;isOpen?:boolean;onExpired:()=>void}){
  const [series,setSeries]=useState<SeriesState>(emptySeries);
  const [width,setWidth]=useState(0);
  const [layer,setLayer]=useState<Layer|null>(null);
  const [hover,setHover]=useState<{x:number;y:number}|null>(null);
  const [focused,setFocused]=useState(false);
  const [,redraw]=useReducer((x:number)=>x+1,0);
  const frame=useRef<Frame>({key:"",view:{spacing:9,offset:2},range:null});
  const loop=useRef({running:false,stopGlide:null as null|(()=>void),gliding:false,still:false});
  const gesture=useRef<{x0:number;y0:number;view:ChartView;moved:boolean;samples:{x:number;t:number}[];mode:"pan"|"zoom"}|null>(null);
  const expiry=useRef(onExpired);expiry.current=onExpired;
  const engine=useMemo(()=>createSeries(async(interval:Interval,before:string|null)=>{
    try{
      return await request<ChartPage>(session.base,path+"/chart?interval="+interval+(before?"&before="+encodeURIComponent(before):""),session.token);
    }catch(e){if(e instanceof HttpError && e.status===401)expiry.current();throw e;}
  },setSeries),[path,session.base,session.token]);
  useEffect(()=>{
    engine.active(AppState.currentState!=="background" && AppState.currentState!=="inactive");
    void engine.select("1d");
    const sub=AppState.addEventListener("change",state=>engine.active(state==="active"));
    return ()=>{sub.remove();engine.dispose();loop.current.stopGlide?.();};
  },[engine]);
  useEffect(()=>{void AccessibilityInfo.isReduceMotionEnabled().then(v=>{loop.current.still=v;}).catch(()=>{});},[]);
  // Live bars: keep refreshing the newest page while the market can move.
  useEffect(()=>{
    if(series.loading || isOpen===false)return;
    const t=setInterval(()=>{if(AppState.currentState==="active")void engine.refresh();},minutes[series.interval]?30000:75000);
    return ()=>clearInterval(t);
  },[engine,series.loading,series.interval,isOpen]);

  const bars=series.bars, n=bars.length;
  const height=width>840?340:270, volH=Math.round(height*0.2), priceH=height-volH;
  const key=path+":"+series.interval;
  if(n && width>0 && frame.current.key!==key){
    frame.current={key,view:initialView(n,width,series.interval),range:null};
  }
  const view=n&&width?clampView(frame.current.view,n,width):frame.current.view;
  frame.current.view=view;
  const vis=visibleRange(view,n,width);
  const target=n?priceRange(bars,vis.from,vis.to):null;
  if(!frame.current.range && target)frame.current.range=target;
  const range=frame.current.range;

  // A new layout is due when the visible bars leave the laid-out window, the zoom has drifted
  // far from the layout's spacing, or the autoscale has moved far from the layout's price range.
  const needsLayout=useCallback((l:Layer|null,v:ChartView,r:Range|null)=>{
    if(!r||!n||!width)return false;
    if(!l||l.bars!==bars||l.width!==width)return true;
    const w=visibleRange(v,n,width), k=v.spacing/l.spacing, sy=(l.ref.top-l.ref.bottom)/Math.max(1e-9,r.top-r.bottom);
    return n-1-w.to<l.dFrom || n-1-w.from>l.dTo || k<0.8 || k>1.25 || sy<0.45 || sy>2.2 || r.volume>l.ref.volume*2.5;
  },[bars,n,width]);
  const layout=useCallback((v:ChartView,r:Range):Layer=>{
    const w=visibleRange(v,n,width), pad=Math.ceil((w.to-w.from+1)*0.6)+6;
    return {bars,width,spacing:v.spacing,ref:{...r,volume:Math.max(1,r.volume)},dFrom:Math.max(0,n-1-Math.min(n-1,w.to+pad)),dTo:n-1-Math.max(0,w.from-pad)};
  },[bars,n,width]);
  if(range && needsLayout(layer,view,range)){
    // Updating state during render applies the new layout in this same commit, so nothing jumps.
    setLayer(layout(view,range));
  }

  // One animation loop drives inertia and the price-scale easing; it stops when both settle.
  const kick=useCallback(()=>{
    const l=loop.current;
    if(l.running)return;
    l.running=true;
    const step=()=>{
      const f=frame.current, st=engine.state();
      const nn=st.bars.length;
      if(!nn||!width){l.running=false;return;}
      const w=visibleRange(f.view,nn,width), t=priceRange(st.bars,w.from,w.to);
      const settled=!t||(f.range&&t.top===f.range.top&&t.bottom===f.range.bottom&&t.volume===f.range.volume);
      if(t)f.range=l.still?t:ease(f.range,t,0.3);
      redraw();
      if(settled && !l.gliding && !gesture.current){l.running=false;return;}
      raf(step);
    };
    raf(step);
  },[engine,width]);
  useEffect(()=>{if(target)kick();},[target?.top,target?.bottom,target?.volume,kick]);

  // History is fetched before the user reaches its edge.
  useEffect(()=>{
    if(n && series.hasOlder && !series.loadingOlder && vis.from<Math.max(30,(vis.to-vis.from))) void engine.loadOlder();
  },[n,vis.from,vis.to,series.hasOlder,series.loadingOlder,engine]);

  // Interval and symbol changes fade the new series in.
  const fade=useRef(new Animated.Value(1)).current;
  const shown=useRef("");
  useEffect(()=>{
    if(!n||shown.current===key)return;
    shown.current=key;
    if(loop.current.still)return;
    fade.setValue(0.25);
    Animated.timing(fade,{toValue:1,duration:260,easing:Easing.out(Easing.cubic),useNativeDriver:true}).start();
  },[n,key,fade]);

  function setView(next:ChartView){frame.current.view=clampView(next,n,width);kick();}
  function stopGlide(){loop.current.stopGlide?.();loop.current.stopGlide=null;loop.current.gliding=false;}
  function zoom(factor:number,anchor=width){if(n&&width){stopGlide();setView(zoomView(frame.current.view,n,width,factor,anchor));}}
  function latest(){if(n&&width){stopGlide();setView(initialView(n,width,series.interval));}}
  function begin(x:number,y:number,mode:"pan"|"zoom"){
    stopGlide();
    gesture.current={x0:x,y0:y,view:frame.current.view,moved:false,samples:[{x,t:Date.now()}],mode};
  }
  function move(x:number){
    const g=gesture.current;
    if(!g||!n)return;
    const dx=x-g.x0;
    if(Math.abs(dx)>3)g.moved=true;
    g.samples.push({x,t:Date.now()});
    if(g.samples.length>6)g.samples.shift();
    if(g.mode==="pan")frame.current.view=panView(g.view,n,width,dx);
    else frame.current.view=zoomView(g.view,n,width,Math.exp(dx*0.008),width);
    if(hover)setHover(null);
    kick();
  }
  function end(x:number,y:number,localX:number,localY:number){
    const g=gesture.current;
    gesture.current=null;
    if(!g)return;
    if(!g.moved && g.mode==="pan"){setHover({x:localX,y:localY});return;}
    if(g.mode!=="pan"||loop.current.still)return;
    const first=g.samples[0], last=g.samples[g.samples.length-1];
    // A pointer held still before release does not fling.
    const dt=Math.max(1,last.t-first.t), velocity=dt>140||Date.now()-last.t>80?0:(last.x-first.x)/dt;
    loop.current.gliding=true;
    loop.current.stopGlide=glide(velocity,dx=>{frame.current.view=panView(frame.current.view,n,width,dx);kick();},()=>{loop.current.gliding=false;loop.current.stopGlide=null;});
    kick();
  }

  const yOf=(p:number)=>range?(range.top-p)*priceH/Math.max(1e-9,range.top-range.bottom):0;
  const hoverIndex=hover&&n?indexAtX(view,n,width,hover.x):null;
  const shownIndex=hoverIndex??(n?n-1:null);
  const item=shownIndex!=null?bars[shownIndex]:undefined, prev=shownIndex!=null?bars[shownIndex-1]:undefined;
  const change=item&&prev?item.close-prev.close:null;
  const last=n?bars[n-1]:undefined, lastPrev=n>1?bars[n-2]:undefined;
  const lastColor=last?(lastPrev&&last.close<lastPrev.close?palette.down:palette.up):palette.up;
  const ticks=range?priceTicks(range.top,range.bottom,priceH):[];
  const dates=n&&width?timeTicks(view,n,width,minutes[series.interval]?120:96):[];
  const unit=market==="US"?"USD":"KRW";
  // Transform of the laid-out candles: x pans and zooms around the right edge, y maps the
  // layout's reference range onto the current (eased) range.
  const transform=(h:number,kind:"price"|"volume")=>{
    if(!layer||!range)return [];
    const kx=view.spacing/layer.spacing, tx=-view.offset*view.spacing;
    if(kind==="price"){
      const sy=(layer.ref.top-layer.ref.bottom)/Math.max(1e-9,range.top-range.bottom), c=h/2;
      const ty=(range.top-layer.ref.top)*h/Math.max(1e-9,range.top-range.bottom)-c+sy*c;
      return [{translateX:tx},{translateY:ty},{scaleX:kx},{scaleY:sy}];
    }
    const sy=layer.ref.volume/Math.max(1,range.volume), c=h/2;
    return [{translateX:tx},{translateY:(h-c)*(1-sy)},{scaleX:kx},{scaleY:sy}];
  };
  const keyboard={
    focusable:true,
    keyDownEvents:[{code:"ArrowLeft"},{code:"ArrowRight"},{code:"Escape"},{code:"Home"},{code:"Minus"},{code:"Equal"},{code:"NumpadAdd"},{code:"NumpadSubtract"}],
    onKeyDown:({nativeEvent:{key,code}}:{nativeEvent:{key:string;code?:string}})=>{
      if(!n)return;
      if(key==="Escape"){setHover(null);return;}
      if(key==="Home"){latest();return;}
      if(key==="+"||key==="="||code==="NumpadAdd"){zoom(1.25);return;}
      if(key==="-"||code==="NumpadSubtract"){zoom(0.8);return;}
      if(key==="ArrowLeft"||key==="ArrowRight"){
        const base=hoverIndex??n-1, next=Math.min(n-1,Math.max(0,base+(key==="ArrowRight"?1:-1)));
        const x=width-(n-1-next+view.offset+0.5)*view.spacing;
        if(x<view.spacing*2||x>width-view.spacing*2)setView(panView(view,n,width,x<view.spacing*2?view.spacing*3:-view.spacing*3));
        setHover({x:width-(n-1-next+frame.current.view.offset+0.5)*frame.current.view.spacing,y:yOf(bars[next].close)});
      }
    }
  };
  // React Native Windows delivers mouse movement as pointer events (responder moves are not sent
  // for a mouse drag), so dragging is tracked from pointer down/move/up on the plot itself.
  type PointerLike={nativeEvent:{offsetX?:number;offsetY?:number;locationX?:number;locationY?:number;pageX?:number;clientX?:number;pageY?:number;clientY?:number;buttons?:number}};
  const at=(e:PointerLike)=>({x:e.nativeEvent.offsetX??e.nativeEvent.locationX, y:e.nativeEvent.offsetY??e.nativeEvent.locationY,
    page:e.nativeEvent.pageX??e.nativeEvent.clientX??0, pageY:e.nativeEvent.pageY??e.nativeEvent.clientY??0});
  const dragging=(mode:"pan"|"zoom")=>({
    onPointerDown:(e:PointerLike)=>{const p=at(e);begin(p.page,p.pageY,mode);},
    onPointerMove:(e:PointerLike)=>{
      const p=at(e);
      // RNW reports buttons=0 on hover-path moves even while the button is held, so the drag
      // ends only on pointer up or leave.
      if(gesture.current?.mode===mode){move(p.page);return;}
      if(mode==="pan"&&!gesture.current&&p.x!=null&&p.y!=null)setHover({x:p.x,y:p.y});
    },
    onPointerUp:(e:PointerLike)=>{const p=at(e);if(gesture.current?.mode===mode)end(p.page,p.pageY,p.x??0,p.y??0);},
    onPointerLeave:(e:PointerLike)=>{
      const p=at(e);
      if(gesture.current?.mode===mode)end(p.page,p.pageY,p.x??0,p.y??0);
      else if(mode==="pan")setHover(null);
    },
  }) as object;
  const pointer=dragging("pan");
  const crossPrice=hover&&range&&hover.y<=priceH?range.top-hover.y*(range.top-range.bottom)/priceH:null;
  const crossX=hoverIndex!=null?width-(n-1-hoverIndex+view.offset+0.5)*view.spacing:null;
  const lastY=last&&range?yOf(last.close):null;

  return <View style={s.section}>
    <View style={s.head}>
      <Text accessibilityRole="header" style={s.heading}>가격 차트</Text>
      <View style={s.segment} accessibilityLabel="봉 간격">{Object.entries(intervals).map(([id,label])=>
        <Pressable key={id} accessibilityRole="button" accessibilityLabel={label+"봉"} accessibilityState={{selected:series.interval===id}}
          onPress={()=>{setHover(null);stopGlide();void engine.select(id as Interval);}} style={[s.interval,id===series.interval&&s.active]}>
          <Text style={[s.intervalText,id===series.interval&&s.activeText]}>{label}</Text>
        </Pressable>)}</View>
      <View style={s.tools}>
        <Pressable accessibilityRole="button" accessibilityLabel="축소" onPress={()=>zoom(0.8)} style={s.tool}><Text style={s.toolText}>－</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="확대" onPress={()=>zoom(1.25)} style={s.tool}><Text style={s.toolText}>＋</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="최신 봉으로" onPress={latest} style={[s.tool,s.toolWide]}><Text style={s.toolText}>최신 ⇥</Text></Pressable>
      </View>
    </View>
    <View style={s.frame}>
      <View style={s.plotRow}>
        <View accessible accessibilityRole="image" accessibilityLabel={intervals[series.interval]+"봉 가격 차트 · "+n+"개"}
          accessibilityHint="끌어서 이동, 아래 날짜 축을 좌우로 끌면 확대·축소, 방향키로 봉 조회, +/− 로 확대·축소, Home 으로 최신 봉."
          {...keyboard} {...pointer} onFocus={()=>setFocused(true)} onBlur={()=>{setFocused(false);setHover(null);}}
          style={[s.plot,{height}]} onLayout={e=>setWidth(Math.max(1,Math.round(e.nativeEvent.layout.width)))}>
          {ticks.map(t=><View key={"g"+t} pointerEvents="none" style={[s.gridH,{top:yOf(t)}]}/>)}
          {dates.map(i=><View key={"d"+bars[i].at} pointerEvents="none" style={[s.gridV,{left:width-(n-1-i+view.offset+0.5)*view.spacing}]}/>)}
          <View pointerEvents="none" style={[s.split,{top:priceH}]}/>
          {layer && range && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill,{opacity:fade}]}>
            <View pointerEvents="none" style={[s.anchor,{left:width,height:priceH,transform:transform(priceH,"price")}]}>
              <Candles layer={layer} priceH={priceH} volH={volH} kind="price"/>
            </View>
            <View pointerEvents="none" style={[s.anchor,{left:width,top:priceH,height:volH,transform:transform(volH,"volume")}]}>
              <Candles layer={layer} priceH={priceH} volH={volH} kind="volume"/>
            </View>
          </Animated.View>}
          {lastY!=null && lastY>=0 && lastY<=priceH && <View pointerEvents="none" style={[s.lastLine,{top:lastY,backgroundColor:lastColor}]}/>}
          {crossX!=null && <View pointerEvents="none" style={[s.crossV,{left:crossX}]}/>}
          {hover && hover.y<=priceH && <View pointerEvents="none" style={[s.crossH,{top:hover.y}]}/>}
          {item && <View pointerEvents="none" style={s.legend}>
            <Text style={s.legendTime}>{timeLabel(item.at,series.interval,market,true)}{minutes[series.interval]?(market==="US"?" 뉴욕":" KST"):""}</Text>
            {([["시",item.open],["고",item.high],["저",item.low]] as const).map(([label,v])=>v!=null&&<View key={label} style={s.pair}>
              <Text style={s.legendText}>{label}</Text><Text style={s.legendValue}>{fmt(v)}</Text></View>)}
            <View style={s.pair}><Text style={s.legendText}>종</Text>
              <Text style={[s.legendValue,{color:change!=null&&change<0?palette.down:palette.up}]}>{fmt(item.close)}</Text></View>
            {change!=null&&prev&&<Text style={[s.legendValue,{color:change<0?palette.down:palette.up}]}>{(change>=0?"+":"")+fmt(change)+" ("+(change>=0?"+":"")+(change/prev.close*100).toFixed(2)+"%)"}</Text>}
            {item.volume!=null&&<View style={s.pair}><Text style={s.legendText}>거래량</Text><Text style={s.legendValue}>{compact(item.volume)}</Text></View>}
          </View>}
          {series.loadingOlder && <View pointerEvents="none" style={s.older}><Text style={s.olderText}>이전 기록 불러오는 중…</Text></View>}
          {focused && <View pointerEvents="none" style={s.focusRing}/>}
        </View>
        <View style={[s.axis,{height}]}>
          {ticks.filter(t=>lastY==null||Math.abs(yOf(t)-lastY)>=20).map(t=><Text key={"p"+t} style={[s.axisText,{top:Math.max(0,Math.min(priceH-16,yOf(t)-8))}]}>{priceDigits(t)}</Text>)}
          {lastY!=null && last && lastY>=0 && lastY<=priceH && <View style={[s.tag,{top:Math.max(0,Math.min(priceH-20,lastY-10)),backgroundColor:lastColor}]}>
            <Text style={s.tagText}>{priceDigits(last.close)}</Text></View>}
          {crossPrice!=null && hover && <View style={[s.tag,s.crossTag,{top:Math.max(0,Math.min(priceH-20,hover.y-10))}]}>
            <Text style={s.tagText}>{priceDigits(crossPrice)}</Text></View>}
          {range && range.volume>0 && <Text style={[s.axisText,{top:priceH+2}]}>{compact(range.volume)}</Text>}
        </View>
      </View>
      {/* Dragging the date axis zooms around the newest visible bar, as in desktop trading charts. */}
      <View style={[s.dates,{marginRight:axisWidth}]} accessibilityHint="좌우로 끌어 확대·축소" {...dragging("zoom")}>
        {dates.map(i=>{
          const x=width-(n-1-i+view.offset+0.5)*view.spacing;
          return <Text key={"t"+bars[i].at} numberOfLines={1} style={[s.dateText,{left:Math.max(0,Math.min(width-84,x-42))}]}>{timeLabel(bars[i].at,series.interval,market)}</Text>;
        })}
        {crossX!=null && hoverIndex!=null && <View style={[s.dateTag,{left:Math.max(0,Math.min(width-120,crossX-60))}]}>
          <Text numberOfLines={1} style={s.tagText}>{timeLabel(bars[hoverIndex].at,series.interval,market,true)}</Text></View>}
      </View>
    </View>
    {!n && <Text style={s.label}>{series.loading?"차트 조회 중":series.error?"차트 조회 대기 · "+series.error:"이 종목의 관측 자료가 없습니다."}</Text>}
    <Text accessibilityLiveRegion="polite" style={s.small}>{[n?unit+" · 끌어서 이동 · 날짜 축을 끌어 확대·축소":null,series.error&&n?series.error:null,series.source,series.notice,
      !series.hasOlder&&n&&vis.from===0?"가장 오래된 기록입니다.":null].filter(Boolean).join(" · ")}</Text>
  </View>;
}
const s=StyleSheet.create({
  section:{gap:8,minWidth:0},
  head:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:10,marginTop:10},
  heading:{fontSize:16,color:theme.text,fontWeight:"700",marginRight:4},
  segment:{flexDirection:"row",flexWrap:"wrap",backgroundColor:theme.field,borderRadius:8,padding:3,gap:2,borderWidth:1,borderColor:theme.border},
  interval:{minHeight:28,minWidth:44,alignItems:"center",justifyContent:"center",paddingHorizontal:8,borderRadius:6},
  active:{backgroundColor:theme.panel2},intervalText:{fontSize:13,color:theme.muted},activeText:{color:theme.mint,fontWeight:"700"},
  tools:{flexDirection:"row",gap:4,marginLeft:"auto"},
  tool:{minWidth:32,height:32,borderRadius:6,alignItems:"center",justifyContent:"center",backgroundColor:theme.field,borderWidth:1,borderColor:theme.border},
  toolWide:{paddingHorizontal:10},toolText:{fontSize:13,color:theme.buttonText,fontWeight:"600"},
  frame:{backgroundColor:"#101d30",borderRadius:10,borderWidth:1,borderColor:theme.border,paddingTop:6,paddingLeft:6,overflow:"hidden"},
  plotRow:{flexDirection:"row"},
  plot:{flex:1,minWidth:0,overflow:"hidden"},
  anchor:{position:"absolute",top:0,width:0},
  gridH:{position:"absolute",left:0,right:0,height:1,backgroundColor:palette.grid},
  gridV:{position:"absolute",top:0,bottom:0,width:1,backgroundColor:palette.grid},
  split:{position:"absolute",left:0,right:0,height:1,backgroundColor:"rgba(120,146,170,0.22)"},
  lastLine:{position:"absolute",left:0,right:0,height:1,opacity:0.55},
  crossV:{position:"absolute",top:0,bottom:0,width:1,backgroundColor:palette.cross},
  crossH:{position:"absolute",left:0,right:0,height:1,backgroundColor:palette.cross},
  legend:{position:"absolute",left:8,top:6,flexDirection:"row",flexWrap:"wrap",gap:10,alignItems:"baseline",paddingVertical:3,paddingHorizontal:8,
    borderRadius:6,backgroundColor:"rgba(16,29,48,0.78)"},
  pair:{flexDirection:"row",gap:4,alignItems:"baseline"},
  legendTime:{fontSize:12,color:theme.muted,fontWeight:"600"},legendText:{fontSize:12,color:theme.muted},
  legendValue:{fontSize:12,color:theme.text,fontWeight:"600",fontVariant:["tabular-nums"]},
  older:{position:"absolute",left:8,bottom:8,paddingHorizontal:8,paddingVertical:3,borderRadius:6,backgroundColor:"rgba(16,29,48,0.85)"},
  olderText:{fontSize:11,color:theme.muted},
  axis:{width:axisWidth,borderLeftWidth:1,borderLeftColor:"rgba(120,146,170,0.22)"},
  axisText:{position:"absolute",left:8,right:4,fontSize:11,color:palette.axis,fontVariant:["tabular-nums"]},
  tag:{position:"absolute",left:2,right:2,height:20,borderRadius:4,justifyContent:"center",paddingHorizontal:5},
  crossTag:{backgroundColor:"#2f4766"},
  tagText:{fontSize:11,color:"#ffffff",fontWeight:"700",fontVariant:["tabular-nums"]},
  dates:{height:dateHeight,borderTopWidth:1,borderTopColor:"rgba(120,146,170,0.22)"},
  dateText:{position:"absolute",top:4,width:84,textAlign:"center",fontSize:11,color:palette.axis},
  dateTag:{position:"absolute",top:1,width:120,height:20,borderRadius:4,backgroundColor:"#2f4766",alignItems:"center",justifyContent:"center"},
  focusRing:{...StyleSheet.absoluteFillObject,borderColor:theme.focus,borderWidth:1,borderRadius:4},
  small:{fontSize:12,color:theme.muted},label:{fontSize:14,color:theme.text},
});
