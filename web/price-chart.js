"use strict";

/*
 * Price chart on TradingView Lightweight Charts (web/vendor/lightweight-charts.js, Apache-2.0).
 * Shared by the browser and the Windows chart frame (web/chart-frame.js).
 *
 * What makes it feel continuous:
 * - one canvas chart for the whole history: drag, wheel, pinch and kinetic scrolling never redraw from scratch;
 * - older pages load before the left edge is reached and are prepended without moving the view;
 * - the price axis eases toward the visible range instead of jumping on every pan or zoom;
 * - an interval change keeps the visible time window when possible and never labels old bars with the new interval;
 * - refreshes update only the newest bars.
 */
const priceChart = (() => {
  const intervals = {"1m":"1분","5m":"5분","15m":"15분","1h":"1시간","1d":"일","1w":"주","1mo":"월","1y":"년"};
  const minutes = {"1m":1,"5m":5,"15m":15,"1h":60};
  const palette = {
    panel:"#16263b", grid:"rgba(120,146,180,.10)", text:"#9fb3c8", line:"#2c4260", cross:"rgba(159,179,200,.55)",
    label:"#24405f", up:"#f2616d", down:"#5c9bff", flat:"#8a9bb0", close:"#77e5cc", ma20:"#f3c977", ma60:"#b48cff",
  };
  const compact = new Intl.NumberFormat("ko-KR",{notation:"compact",maximumFractionDigits:1});
  const complete = b=>[b.open,b.high,b.low,b.close].every(Number.isFinite) && b.low<=Math.min(b.open,b.close) && b.high>=Math.max(b.open,b.close);
  const zones = {KR:"Asia/Seoul",US:"America/New_York"};
  const wallClocks = new Map();
  /** Lightweight Charts shows UTC; intraday bars are shifted to the exchange's wall clock, daily bars use the date. */
  function timeOf(at, interval, market) {
    if(!minutes[interval])return at.slice(0,10);
    const zone=zones[market]??"UTC";
    if(!wallClocks.has(zone))wallClocks.set(zone,new Intl.DateTimeFormat("en-US",{timeZone:zone,hourCycle:"h23",
      year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}));
    const p=Object.fromEntries(wallClocks.get(zone).formatToParts(new Date(at)).map(x=>[x.type,x.value]));
    return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour%24,+p.minute)/1000;
  }
  const keyOf = t=>typeof t==="object"&&t ? t.year+"-"+String(t.month).padStart(2,"0")+"-"+String(t.day).padStart(2,"0") : String(t);
  function label(at, interval, market) {
    if(interval==="1y")return at.slice(0,4)+"년";
    if(interval==="1mo")return at.slice(0,4)+"."+at.slice(5,7);
    if(!minutes[interval])return at.slice(0,10).replaceAll("-",".");
    const t=timeOf(at,interval,market), d=new Date(t*1000);
    return String(d.getUTCMonth()+1).padStart(2,"0")+"."+String(d.getUTCDate()).padStart(2,"0")+" "+
      String(d.getUTCHours()).padStart(2,"0")+":"+String(d.getUTCMinutes()).padStart(2,"0")+(market==="US"?" 뉴욕":"");
  }
  /** Simple moving average over closes; null until the window is full. */
  function average(bars, n) {
    const out=new Array(bars.length).fill(null);let sum=0;
    for(let i=0;i<bars.length;i++){sum+=bars[i].close;if(i>=n)sum-=bars[i-n].close;if(i>=n-1)out[i]=sum/n;}
    return out;
  }
  /** Merge pages by bar time; later values replace earlier ones. */
  function merge(current, incoming) {
    const map=new Map(current.map(b=>[b.at,b]));
    for(const b of incoming)map.set(b.at,b);
    return [...map.values()].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0);
  }
  /** Price window for bars[from..to]: highs and lows of complete bars, closes otherwise, with a margin. */
  function window_(bars, from, to) {
    let lo=Infinity, hi=-Infinity;
    for(let i=Math.max(0,Math.floor(from));i<=Math.min(bars.length-1,Math.ceil(to));i++){
      const b=bars[i], ok=complete(b);
      lo=Math.min(lo,ok?b.low:b.close);hi=Math.max(hi,ok?b.high:b.close);
    }
    if(!Number.isFinite(lo))return null;
    const pad=(hi-lo)*.08||Math.max(Math.abs(hi)*.004,.001);
    return {from:Math.max(0,lo-pad),to:hi+pad};
  }
  function volumeTop(bars, from, to) {
    let hi=0;
    for(let i=Math.max(0,Math.floor(from));i<=Math.min(bars.length-1,Math.ceil(to));i++)if(Number.isFinite(bars[i].volume))hi=Math.max(hi,bars[i].volume);
    return hi>0?hi*1.08:null;
  }
  /** Eases a {from,to} range toward a target every frame; calls apply(range) until it settles. */
  function easer(apply, ms=140) {
    let shown=null, target=null, raf=0, last=0;
    const still=typeof matchMedia==="function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    function frame(now){
      raf=0;
      const k=1-Math.exp(-Math.min(64,now-(last||now-16))/ms);last=now;
      shown={from:shown.from+(target.from-shown.from)*k,to:shown.to+(target.to-shown.to)*k};
      const span=Math.max(1e-9,target.to-target.from);
      if(Math.abs(shown.from-target.from)<span*.002 && Math.abs(shown.to-target.to)<span*.002){shown={...target};apply(shown);return;}
      apply(shown);raf=requestAnimationFrame(frame);
    }
    return {
      to(next, jump=false){
        if(!next)return;
        target=next;
        if(!shown||jump||still||typeof requestAnimationFrame!=="function"){shown={...next};cancelAnimationFrame?.(raf);raf=0;apply(shown);return;}
        if(!raf){last=0;raf=requestAnimationFrame(frame);}
      },
      stop(){if(raf)cancelAnimationFrame(raf);raf=0;},
    };
  }

  /**
   * create(host, options) mounts a chart in host.
   * options.load(interval, before) returns a chart page {bars, nextBefore, source, notice, refreshAfterMs}.
   * options.onStatus(state) receives {interval, loading, older, error, source, notice, count, hasCloses}.
   */
  function create(host, options) {
    const LW=window.LightweightCharts;
    if(!LW)throw new Error("차트 모듈을 불러오지 못했습니다.");
    const market=options.market==="US"?"US":"KR";
    // Won prices are whole numbers; dollar prices show cents.
    const number=new Intl.NumberFormat("ko-KR",{maximumFractionDigits:market==="US"?2:0,minimumFractionDigits:market==="US"?2:0});
    let interval=options.interval&&intervals[options.interval]?options.interval:"1d";
    let bars=[], cursor=null, loadingOlder=false, error="", page=null, generation=0, disposed=false, timer=0, olderTimer=0, visible=true, failures=0, refreshSeq=0;
    let switching=false, badgeTimer=0;
    const events=new AbortController();
    let times=[], byTime=new Map(), kbd=null; // kbd: the keyboard cursor's bar time (bar.at), kept across history loads

    host.classList.add("price-chart");
    host.tabIndex=0;
    host.setAttribute("role","application");
    host.setAttribute("aria-roledescription","가격 차트");
    const legend=document.createElement("div");legend.className="pc-legend";legend.setAttribute("aria-live","off");
    const badge=document.createElement("div");badge.className="pc-badge";badge.hidden=true;
    const latest=document.createElement("button");latest.type="button";latest.className="pc-latest";latest.textContent="최신 ›";latest.hidden=true;
    latest.setAttribute("aria-label","최신 봉으로 이동");
    const canvasHost=document.createElement("div");canvasHost.className="pc-canvas";
    host.replaceChildren(canvasHost,legend,badge,latest);

    const chart=LW.createChart(canvasHost,{
      autoSize:true,
      layout:{background:{type:LW.ColorType.Solid,color:palette.panel},textColor:palette.text,fontSize:11,
        fontFamily:"Pretendard, 'Segoe UI', 'Malgun Gothic', system-ui, sans-serif",attributionLogo:false,
        panes:{separatorColor:palette.line,separatorHoverColor:"rgba(119,229,204,.25)",enableResize:true}},
      grid:{vertLines:{color:palette.grid},horzLines:{color:palette.grid}},
      crosshair:{mode:LW.CrosshairMode.Normal,
        vertLine:{color:palette.cross,width:1,style:LW.LineStyle.Dashed,labelBackgroundColor:palette.label},
        horzLine:{color:palette.cross,width:1,style:LW.LineStyle.Dashed,labelBackgroundColor:palette.label}},
      rightPriceScale:{borderVisible:false,autoScale:false,scaleMargins:{top:.06,bottom:.04},minimumWidth:72},
      timeScale:{borderVisible:false,rightOffset:5,barSpacing:9,minBarSpacing:1.2,timeVisible:!!minutes[interval],secondsVisible:false,
        lockVisibleTimeRangeOnResize:true,shiftVisibleRangeOnNewBar:true,
        tickMarkFormatter:(time,type)=>{
          const k=keyOf(time);
          if(typeof time==="number"){const d=new Date(time*1000);
            return type<=2?(type===0?d.getUTCFullYear()+"년":type===1?(d.getUTCMonth()+1)+"월":(d.getUTCMonth()+1)+"/"+d.getUTCDate()):
              String(d.getUTCHours()).padStart(2,"0")+":"+String(d.getUTCMinutes()).padStart(2,"0");}
          return type===0?k.slice(0,4)+"년":type===1?Number(k.slice(5,7))+"월":Number(k.slice(5,7))+"/"+Number(k.slice(8,10));
        }},
      localization:{locale:"ko-KR",priceFormatter:v=>number.format(v),
        timeFormatter:time=>{const b=byTime.get(keyOf(time));return b?label(b.at,interval,market):keyOf(time);}},
      kineticScroll:{mouse:true,touch:true},
      handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},
      handleScale:{mouseWheel:true,pinch:true,axisPressedMouseMove:{time:true,price:false},axisDoubleClickReset:{time:true,price:false}},
    });
    const candles=chart.addSeries(LW.CandlestickSeries,{upColor:palette.up,downColor:palette.down,borderVisible:false,
      wickUpColor:palette.up,wickDownColor:palette.down,priceLineVisible:true,priceLineWidth:1,priceLineStyle:LW.LineStyle.Dotted,lastValueVisible:true});
    const closes=chart.addSeries(LW.LineSeries,{color:palette.close,lineWidth:2,priceLineVisible:false,lastValueVisible:false,
      crosshairMarkerVisible:false});
    const ma20=chart.addSeries(LW.LineSeries,{color:palette.ma20,lineWidth:1,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
    const ma60=chart.addSeries(LW.LineSeries,{color:palette.ma60,lineWidth:1,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
    const volume=chart.addSeries(LW.HistogramSeries,{priceFormat:{type:"custom",minMove:1,formatter:v=>compact.format(v)},priceLineVisible:false,lastValueVisible:false},1);
    volume.priceScale().applyOptions({autoScale:false,scaleMargins:{top:.12,bottom:0},borderVisible:false,minimumWidth:72});
    const resizePanes=()=>{if(disposed)return;const panes=chart.panes(),h=canvasHost.clientHeight;if(panes[1]&&h>0)panes[1].setHeight(Math.round(h*.2));};
    resizePanes();

    const priceEase=easer(r=>candles.priceScale().setVisibleRange(r));
    const volumeEase=easer(r=>volume.priceScale().setVisibleRange(r));

    function status(extra) {
      options.onStatus?.({interval,loading:switching||(!error&&(!page||(!bars.length&&pending(page)))),older:loadingOlder,error,source:page?.source??"",notice:page?.notice??"",
        count:bars.length,hasCloses:bars.some(b=>!complete(b)),...extra});
    }
    function paint(keepView=true) {
      times=bars.map(b=>timeOf(b.at,interval,market));
      byTime=new Map(bars.map((b,i)=>[keyOf(times[i]),b]));
      candles.setData(bars.map((b,i)=>complete(b)?{time:times[i],open:b.open,high:b.high,low:b.low,close:b.close}:{time:times[i]}));
      closes.setData(bars.map((b,i)=>complete(b)?{time:times[i]}:{time:times[i],value:b.close}));
      const a20=average(bars,20),a60=average(bars,60);
      ma20.setData(bars.map((b,i)=>a20[i]==null?{time:times[i]}:{time:times[i],value:a20[i]}));
      ma60.setData(bars.map((b,i)=>a60[i]==null?{time:times[i]}:{time:times[i],value:a60[i]}));
      volume.setData(bars.map((b,i)=>Number.isFinite(b.volume)?{time:times[i],value:b.volume,
        color:complete(b)?(b.close>b.open?"rgba(242,97,109,.45)":b.close<b.open?"rgba(92,155,255,.45)":"rgba(138,155,176,.4)"):"rgba(119,229,204,.3)"}:{time:times[i]}));
      if(!keepView)chart.timeScale().scrollToPosition(chart.timeScale().options().rightOffset,false);
      fit(!keepView);
      showLegend(null);
    }
    function fit(jump=false) {
      const r=chart.timeScale().getVisibleLogicalRange();
      if(!r||!bars.length)return;
      priceEase.to(window_(bars,r.from,r.to),jump);
      const v=volumeTop(bars,r.from,r.to);
      if(v)volumeEase.to({from:0,to:v},jump);
    }
    function showLegend(param) {
      const b=param?.time!=null?byTime.get(keyOf(param.time)):bars[bars.length-1];
      if(!b){legend.replaceChildren();return;}
      const i=bars.indexOf(b), prev=bars[i-1], change=prev?((b.close-prev.close)/prev.close)*100:null;
      const tone=change==null?"":change>0?"pc-up":change<0?"pc-down":"";
      const cell=(k,v,cls="")=>{const s=document.createElement("span");s.className=cls;const t=document.createElement("small");t.textContent=k;
        s.append(t," "+v);return s;};
      const head=document.createElement("strong");head.textContent=label(b.at,interval,market);
      const a20=average(bars.slice(Math.max(0,i-19),i+1),20).pop(), a60=average(bars.slice(Math.max(0,i-59),i+1),60).pop();
      legend.replaceChildren(head,
        ...(complete(b)?[cell("시",number.format(b.open)),cell("고",number.format(b.high)),cell("저",number.format(b.low))]:[]),
        cell("종",number.format(b.close)+(change==null?"":" ("+(change>0?"+":"")+change.toFixed(2)+"%)"),tone),
        ...(Number.isFinite(b.volume)?[cell("거래량",compact.format(b.volume))]:[]),
        ...(a20!=null?[cell("MA20",number.format(Math.round(a20*100)/100),"pc-ma20")]:[]),
        ...(a60!=null?[cell("MA60",number.format(Math.round(a60*100)/100),"pc-ma60")]:[]));
    }
    chart.subscribeCrosshairMove(p=>{if(!disposed&&!switching&&(kbd==null||p?.time!=null))showLegend(p);});
    chart.timeScale().subscribeVisibleLogicalRangeChange(r=>{
      if(!r||disposed||switching)return;
      fit();
      latest.hidden=chart.timeScale().scrollPosition()>-3;
      if(r.from<40)void older();
    });

    async function read(before) {
      const result=await options.load(interval,before);
      if((result.interval&&result.interval!==interval)||(result.market&&result.market!==market)||
         (result.symbol&&options.symbol&&result.symbol!==options.symbol))
        throw new Error("선택한 종목과 주기에 맞는 차트가 아닙니다.");
      return result;
    }
    /** A page the server is still fetching from KIS: empty, with a retry hint. It does not mean history ended. */
    const pending=result=>!!result.refreshAfterMs&&!(result.bars?.length);
    let retryOlder=0;
    async function older() {
      if(disposed||!visible||switching||loadingOlder||!cursor||!bars.length)return;
      clearTimeout(olderTimer);
      loadingOlder=true;badge.textContent="이전 봉 불러오는 중";badge.hidden=false;status();
      const ticket=generation;
      try{
        const result=await read(cursor);
        if(ticket!==generation)return;
        if(pending(result)){retryOlder=result.refreshAfterMs;return;}
        cursor=result.nextBefore&&result.nextBefore!==cursor?result.nextBefore:null;
        const before=bars.length;
        bars=merge(bars,result.bars??[]);
        if(bars.length>before)paint(true);
        error="";
      }catch(e){if(ticket===generation)error=e instanceof Error?e.message:"이전 봉을 불러오지 못했습니다.";}
      finally{
        if(ticket===generation&&!disposed){
          loadingOlder=false;badge.hidden=!cursor?false:true;
          if(retryOlder){const wait=retryOlder;retryOlder=0;badge.hidden=false;olderTimer=setTimeout(()=>void older(),Math.max(1000,wait));status();return;}
          chart.applyOptions({timeScale:{fixLeftEdge:!cursor}});
          if(!cursor){badge.textContent="처음 봉까지 표시했습니다";badgeTimer=setTimeout(()=>{if(!loadingOlder)badge.hidden=true;},1600);}
          status();
          // Keep loading while the left edge is still near (fast flings, wide zoom).
          const r=chart.timeScale().getVisibleLogicalRange();
          if(cursor&&r&&r.from<40&&!error)olderTimer=setTimeout(()=>void older(),0);
        }
      }
    }
    /** Latest page, merged into the bars already shown; tail changes use update() so the view keeps its place. */
    async function refresh() {
      if(disposed||switching||!visible)return;
      clearTimeout(timer);
      const ticket=generation, seq=++refreshSeq;
      try{
        const result=await read(null);
        // A newer refresh started while this one was in flight: its answer wins.
        if(ticket!==generation||seq!==refreshSeq)return;
        page=result;failures=0;error="";
        const incoming=result.bars??[];
        const first=incoming[0]?.at;
        const tailOnly=bars.length&&first&&first>=bars[0].at&&incoming.every(b=>b.at>=bars[bars.length-1].at||byTime.has(keyOf(timeOf(b.at,interval,market))));
        if(tailOnly){
          const lastAt=bars[bars.length-1].at, changed=incoming.filter(b=>b.at>=lastAt);
          // Interior bars that changed (late corrections) need a full repaint; compare before merging.
          const corrected=incoming.some(b=>{if(b.at>=lastAt)return false;const old=byTime.get(keyOf(timeOf(b.at,interval,market)));
            return !old||old.open!==b.open||old.high!==b.high||old.low!==b.low||old.close!==b.close||old.volume!==b.volume;});
          bars=merge(bars,incoming);
          times=bars.map(b=>timeOf(b.at,interval,market));byTime=new Map(bars.map((b,i)=>[keyOf(times[i]),b]));
          const a20=average(bars,20),a60=average(bars,60);
          for(const b of changed){
            const i=bars.indexOf(b),t=times[i];
            candles.update(complete(b)?{time:t,open:b.open,high:b.high,low:b.low,close:b.close}:{time:t});
            closes.update(complete(b)?{time:t}:{time:t,value:b.close});
            ma20.update(a20[i]==null?{time:t}:{time:t,value:a20[i]});ma60.update(a60[i]==null?{time:t}:{time:t,value:a60[i]});
            if(Number.isFinite(b.volume))volume.update({time:t,value:b.volume,color:b.close>b.open?"rgba(242,97,109,.45)":b.close<b.open?"rgba(92,155,255,.45)":"rgba(138,155,176,.4)"});
          }
          if(corrected)paint(true);
          fit();showLegend(null);
        }else{
          const wasEmpty=!bars.length;
          bars=merge(bars,incoming);cursor??=result.nextBefore;chart.applyOptions({timeScale:{fixLeftEdge:!cursor&&!result.refreshAfterMs}});paint(!wasEmpty);
        }
      }catch(e){if(ticket===generation&&seq===refreshSeq){error=e instanceof Error?e.message:"차트 데이터를 조회할 수 없습니다.";failures++;}}
      finally{if(ticket===generation&&seq===refreshSeq){status();schedule();}}
    }
    function schedule() {
      clearTimeout(timer);
      if(disposed||!visible)return;
      const wait=page?.refreshAfterMs||(options.isOpen?.()===false?300000:minutes[interval]?30000:75000);
      // Failures back off, capped at five minutes, so a chart recovers by itself when the server does.
      timer=setTimeout(()=>void refresh(),Math.min(300000,Math.max(1000,wait)*2**Math.min(failures,8)));
    }
    /** Switch interval, keeping the visible time window where the new interval has data. */
    async function select(next, first=false) {
      if(disposed||!Object.hasOwn(intervals,next)||(!first&&next===interval&&!error))return;
      const ticket=++generation;
      switching=true;
      clearTimeout(timer);clearTimeout(olderTimer);clearTimeout(badgeTimer);retryOlder=0;
      const r=chart.timeScale().getVisibleLogicalRange();
      const span=r&&bars.length?{from:bars[Math.max(0,Math.ceil(r.from))]?.at,to:bars[Math.min(bars.length-1,Math.floor(r.to))]?.at}:null;
      interval=next;error="";page=null;loadingOlder=false;cursor=null;kbd=null;failures=0;
      priceEase.stop();volumeEase.stop();
      badge.hidden=true;latest.hidden=true;
      if(bars.length){bars=[];chart.clearCrosshairPosition();paint();}
      chart.applyOptions({timeScale:{timeVisible:!!minutes[interval]}});
      host.classList.add("pc-switching");status();
      try{
        // Paint the first page immediately. History is fetched only near the left edge.
        const result=await read(null);
        if(ticket!==generation)return;
        page=result;
        bars=result.bars??[];cursor=result.nextBefore;
        chart.applyOptions({timeScale:{fixLeftEdge:!cursor&&!pending(result)}});
        paint(true);
        if(!bars.length)return;
        const ts=chart.timeScale();
        const fromIndex=span?.from?bars.findIndex(b=>b.at>=span.from):-1, toIndex=span?.to?bars.findLastIndex(b=>b.at<=span.to):-1;
        // Same time window when it reads well; a window that would squeeze bars under ~4px keeps its end and the default spacing.
        const fitBars=Math.max(60,Math.round(canvasHost.clientWidth/9)), roomy=Math.max(fitBars,Math.round(canvasHost.clientWidth/4));
        if(!first&&fromIndex>=0&&toIndex-fromIndex>=24&&toIndex-fromIndex<=roomy)ts.setVisibleLogicalRange({from:fromIndex,to:toIndex});
        else if(!first&&toIndex>=fitBars)ts.setVisibleLogicalRange({from:toIndex-fitBars,to:toIndex});
        else ts.setVisibleLogicalRange({from:bars.length-fitBars,to:bars.length-1+ts.options().rightOffset});
        fit(true);
      }catch(e){if(ticket===generation){
        error=e instanceof Error?e.message:"차트 데이터를 조회할 수 없습니다.";failures++;
        // The previous interval's bars must not mix with the new interval's on the retry.
        bars=[];cursor=null;page=null;paint(true);
      }}
      finally{
        if(ticket===generation){
          switching=false;
          host.classList.remove("pc-switching");
          status();schedule();
          if(cursor&&chart.timeScale().getVisibleLogicalRange()?.from<40)void older();
        }
      }
    }
    latest.addEventListener("click",()=>chart.timeScale().scrollToRealTime());
    // Keyboard: arrows step a bar cursor (legend announces it), PageUp/PageDown pan, +/- zoom, Home/End jump, Esc clears.
    function stepTo(i){
      if(!bars.length)return;
      const k=Math.max(0,Math.min(bars.length-1,i));kbd=bars[k].at;
      const ts=chart.timeScale(),r=ts.getVisibleLogicalRange();
      if(r&&(k<r.from+1||k>r.to-1)){const w=r.to-r.from;ts.setVisibleLogicalRange(k<r.from+1?{from:k-2,to:k-2+w}:{from:k+2-w,to:k+2});}
      legend.setAttribute("aria-live","polite");
      chart.setCrosshairPosition(bars[k].close,times[k],candles);
      showLegend({time:times[k]});
    }
    host.addEventListener("blur",()=>{kbd=null;legend.setAttribute("aria-live","off");chart.clearCrosshairPosition();showLegend(null);},{signal:events.signal});
    host.addEventListener("keydown",e=>{
      if(switching||!bars.length)return;
      const ts=chart.timeScale();
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
        e.preventDefault();
        const r=ts.getVisibleLogicalRange();
        const cur=kbd==null?-1:bars.findIndex(b=>b.at===kbd);
        stepTo(cur<0?Math.min(bars.length-1,Math.floor(r?.to??bars.length-1)):cur+(e.key==="ArrowRight"?1:-1));
      }
      else if(e.key==="PageUp"||e.key==="PageDown"){e.preventDefault();ts.scrollToPosition(ts.scrollPosition()+(e.key==="PageDown"?20:-20),true);}
      else if(e.key==="Escape"&&kbd!=null){kbd=null;chart.clearCrosshairPosition();showLegend(null);}
      else if(e.key==="+"||e.key==="="||e.key==="-"){e.preventDefault();const s=ts.options().barSpacing;ts.applyOptions({barSpacing:Math.max(1.2,Math.min(40,s*(e.key==="-"?0.8:1.25)))});}
      else if(e.key==="End"||e.key==="Home"){e.preventDefault();if(e.key==="End")ts.scrollToRealTime();else ts.scrollToPosition(-bars.length,true);}
    },{signal:events.signal});
    const resize=new ResizeObserver(resizePanes);resize.observe(canvasHost);
    void select(interval,true);
    return {
      select:id=>select(id),
      refresh,
      interval:()=>interval,
      active(value){const was=visible;visible=value;if(value&&!was&&(page||error))void refresh();else if(!value)clearTimeout(timer);},
      dispose(){
        if(disposed)return;
        disposed=true;++generation;events.abort();
        clearTimeout(timer);clearTimeout(olderTimer);clearTimeout(badgeTimer);
        priceEase.stop();volumeEase.stop();resize.disconnect();chart.remove();
        host.classList.remove("pc-switching");host.replaceChildren();
      },
    };
  }
  return {intervals,minutes,create,timeOf,merge,average,window:window_,label};
})();
if(typeof module!=="undefined"&&module.exports)module.exports=priceChart;
