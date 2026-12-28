import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {StyleSheet, Text, View} from "react-native";
import {WebView, type WebViewMessageEvent} from "react-native-webview";
import type {Session, Snapshot} from "./connection";
import {useDeskViewport} from "./DeskViewport";
import {webViewIsland} from "./viewport";
import {Button} from "./controls";
import {performanceInit, performanceMessage, type PerformanceLink, type PerformanceView, type Period} from "./performance-bridge";
import {theme} from "./theme";
import {performanceScrollScript, type ScrollStep} from "./performance-scroll";

type Props = {
  session:Session; data:Snapshot; tab:PerformanceView; selection:Partial<Period>; visible:boolean; revision:number;
  light:boolean; refresh:number; onNavigate:(link:PerformanceLink)=>void; onRange:(period:Period)=>void;
  onExpired:()=>void; fallback:React.ReactNode; onPageScroll:(step:ScrollStep)=>void;
};

// Login and role/mode changes unmount this subtree. A tab change only
// switches the visible read-only view on servers supporting reuse.
export function PerformanceFrame(props:Props) {
  const [attempt,retry] = useState(0);
  return <ReadOnlyFrame key={attempt} {...props} retry={()=>retry(n=>n+1)}/>;
}

function ReadOnlyFrame({session,data,tab,selection,light,refresh,onRange,onNavigate,onExpired,onPageScroll,fallback,retry,visible,revision}:Props & {retry:()=>void}) {
  const web = useRef<WebView>(null);
  const url = session.base + "/performance-frame.html";
  const {scale} = useDeskViewport();
  const [width,setWidth] = useState(0);
  const [height,resize] = useState(0);
  const [failed,fail] = useState(false);
  const authorized = useRef(false);
  const reusable = useRef(false);
  const serial = useRef(0);
  function present() {
    if (!visible) {
      web.current?.postMessage(JSON.stringify({type:"pause"}));
      return;
    }
    web.current?.injectJavaScript(performanceScrollScript(serial.current));
    web.current?.postMessage(performanceInit(session,data,tab,light,selection,reusable.current?serial.current:undefined));
  }
  // A quote/snapshot or a period reported by this frame is not a navigation.
  useLayoutEffect(()=>{
    serial.current++;
    if (!authorized.current) return;
    if (!reusable.current) { retry(); return; }
    if (visible) resize(0);
    present();
  },[visible,tab,revision,light]);
  const mounted = width > 0;
  useEffect(()=>{
    if (!visible || !mounted || failed || height) return;
    const start = [1500,5000].map(delay=>setTimeout(()=>{
      const view = web.current;
      if (!authorized.current && view && "loadUrl" in view && typeof view.loadUrl === "function") view.loadUrl(url);
    },delay));
    const timer = setTimeout(()=>fail(true),15000);
    return ()=>{start.forEach(clearTimeout);clearTimeout(timer);};
  },[visible,mounted,url,height,failed,tab,revision]);
  useEffect(()=>{
    if (visible && authorized.current) web.current?.postMessage(JSON.stringify({type:"refresh"}));
  },[refresh]);
  function receive(event:WebViewMessageEvent) {
    const message = performanceMessage(session.base,event.nativeEvent.url,event.nativeEvent.data,reusable.current?serial.current:undefined);
    if (!message || failed) return;
    if (message.type === "ready") {
      if (authorized.current) return;
      authorized.current = true;
      reusable.current = message.reuse===true;
      present();
      return;
    }
    if (!visible || !authorized.current) return;
    if (message.type === "height") resize(message.height);
    else if (message.type === "scroll" && message.viewId===serial.current) onPageScroll(message.step);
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
  return <View style={[s.panel,{height:space}]} onLayout={e=>{const w=e.nativeEvent.layout.width;if(w>0)setWidth(w);}}>
    {!height && <Text style={s.loading}>기간별 성과를 확인하고 있습니다.</Text>}
    {mounted && <WebView ref={web} source={{uri:url}} onMessage={receive}
      onShouldStartLoadWithRequest={request=>request.url===url}
      onLoadStart={()=>{authorized.current=false;}}
      onError={()=>fail(true)}
      onHttpError={e=>{if(e.nativeEvent.statusCode>=400)fail(true);}}
      containerStyle={[s.frame,webViewIsland(width,space,scale),{opacity:height?1:0}]}
      style={s.web}/>}
  </View>;
}

const s=StyleSheet.create({
  panel:{overflow:"hidden",backgroundColor:theme.panel,borderRadius:12},
  frame:{position:"absolute",left:0,top:0},
  web:{flex:1,backgroundColor:theme.panel},
  warning:{color:theme.focus,fontSize:14},fallback:{gap:10},loading:{padding:20,color:theme.muted},
});
