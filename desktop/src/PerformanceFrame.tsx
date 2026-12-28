import React, {useEffect, useRef, useState} from "react";
import {StyleSheet, Text, View} from "react-native";
import {WebView, type WebViewMessageEvent} from "react-native-webview";
import type {Session, Snapshot} from "./connection";
import {useDeskViewport} from "./DeskViewport";
import {Button} from "./controls";
import {performanceInit, performanceMessage, type PerformanceLink, type PerformanceView, type Period} from "./performance-bridge";
import {theme} from "./theme";

type Props = {
  session:Session; data:Snapshot; tab:PerformanceView; selection:Partial<Period>;
  light:boolean; refresh:number; onNavigate:(link:PerformanceLink)=>void; onRange:(period:Period)=>void;
  onExpired:()=>void; fallback:React.ReactNode;
};

// Keep owner session data out of URIs, history and injected JavaScript. A new
// auth scope or selected view remounts the frame. A quote tick never does.
export function PerformanceFrame(props:Props) {
  const [attempt,retry] = useState(0);
  return <ReadOnlyFrame key={attempt} {...props} retry={()=>retry(n=>n+1)}/>;
}

function ReadOnlyFrame({session,data,tab,selection,light,refresh,onRange,onNavigate,onExpired,fallback,retry}:Props & {retry:()=>void}) {
  const web = useRef<WebView>(null);
  const url = session.base + "/performance-frame.html";
  const {scale} = useDeskViewport();
  const [width,setWidth] = useState(0);
  const [height,resize] = useState(0);
  const [failed,fail] = useState(false);
  const authorized = useRef(false);
  const mounted = width > 0;
  useEffect(()=>{
    if (!mounted || failed || height) return;
    const start = setTimeout(()=>{
      const view = web.current;
      if (!authorized.current && view && "loadUrl" in view && typeof view.loadUrl === "function") view.loadUrl(url);
    },1500);
    const timer = setTimeout(()=>fail(true),15000);
    return ()=>{clearTimeout(start);clearTimeout(timer);};
  },[mounted,url,height,failed]);
  useEffect(()=>{
    if (authorized.current) web.current?.postMessage(JSON.stringify({type:"refresh"}));
  },[refresh]);
  function receive(event:WebViewMessageEvent) {
    const message = performanceMessage(session.base,event.nativeEvent.url,event.nativeEvent.data);
    if (!message || failed) return;
    if (message.type === "ready") {
      authorized.current = true;
      web.current?.postMessage(performanceInit(session,data,tab,light,selection));
      return;
    }
    if (!authorized.current) return;
    if (message.type === "height") resize(message.height);
    else if (message.type === "expired") onExpired();
    else if (message.type === "range") {
      const {from,to,market,symbol}=message;
      onRange({from,to,market,symbol});
    } else if (message.type === "navigate") onNavigate(message);
  }
  if (failed) return <View style={s.fallback}>
    <Text accessibilityRole="alert" style={s.warning}>기간별 성과를 열 수 없어 최근 계좌 조회값만 표시합니다.</Text>
    <Button secondary onPress={retry}>성과 다시 불러오기</Button>
    {fallback}
  </View>;
  const space = height || (tab==="home" ? 310 : 490);
  return <View style={[s.panel,{height:space}]} onLayout={e=>setWidth(e.nativeEvent.layout.width)}>
    {!height && <Text style={s.loading}>기간별 성과를 확인하고 있습니다.</Text>}
    {mounted && <WebView ref={web} source={{uri:url}} onMessage={receive}
      onShouldStartLoadWithRequest={request=>request.url===url}
      onLoadStart={()=>{authorized.current=false;}}
      onError={()=>fail(true)}
      onHttpError={e=>{if(e.nativeEvent.statusCode>=400)fail(true);}}
      containerStyle={[s.frame,{width:Math.max(1,width-1)*scale,height:space*scale,opacity:height?1:0}]}
      style={s.web}/>}
  </View>;
}

const s=StyleSheet.create({
  panel:{overflow:"hidden",backgroundColor:theme.panel,borderRadius:12},
  frame:{position:"absolute",left:0,top:0},
  web:{flex:1,backgroundColor:theme.panel},
  warning:{color:theme.focus,fontSize:14},fallback:{gap:10},loading:{padding:20,color:theme.muted},
});
