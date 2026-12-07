"use strict";

// Shared by the browser and the Windows bundle. Pages are bounded by the server's exclusive cursor.
const stockChart = (() => {
  const intervals = {"1m":"1분","5m":"5분","15m":"15분","1h":"1시간","1d":"1일","1w":"1주","1mo":"1개월","1y":"1년"};
  const minutes = {"1m":1,"5m":5,"15m":15,"1h":60};
  const digits = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
  const clockFormats=new Map();
  function timeLabel(at, interval, market, full = false) {
    if (!minutes[interval]) return interval === "1y" ? at.slice(0,4) : interval === "1mo" ? at.slice(0,7) : at.slice(0,10);
    const key=market+(full?"-full":"-short");
    if(!clockFormats.has(key))clockFormats.set(key,new Intl.DateTimeFormat("ko-KR", {
      timeZone:market === "US" ? "America/New_York" : "Asia/Seoul",
      month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
      ...(full ? {year:"numeric"} : {}),
    }));
    return clockFormats.get(key).format(new Date(at));
  }
  const maxSpacing={"1m":14,"5m":16,"15m":18,"1h":20,"1d":20,"1w":22,"1mo":24,"1y":30};
  // motion: {top,bottom} overrides the price range and reveal (0..1) shows bars from the left; used by animate().
  function plot(bars, width, height, selected, interval="1d", background, motion) {
    if (!bars.length || width < 8 || height < 8) return null;
    const complete = b=>[b.open,b.high,b.low,b.close].every(Number.isFinite) &&
      b.low <= Math.min(b.close,b.open) && b.high >= Math.max(b.close,b.open);
    const high = Math.max(...bars.map(b=>complete(b)?b.high:b.close));
    const low = Math.min(...bars.map(b=>complete(b)?b.low:b.close));
    const margin = (high-low)*0.10 || Math.max(Math.abs(high)*.002, .001);
    const fitTop = high+margin, fitBottom = Math.max(0,low-margin);
    const top = Number.isFinite(motion?.top) ? motion.top : fitTop, bottom = Number.isFinite(motion?.bottom) ? motion.bottom : fitBottom;
    const reveal = Number.isFinite(motion?.reveal) ? Math.max(0,Math.min(1,motion.reveal)) : 1;
    const y = n => 4+(height-8)*(top-n)/(top-bottom);
    // Align the newest bar at the right edge. A short page must not stretch a few
    // minutes across the whole session or report a quote in the empty history.
    const inset=Math.min(9,width/8), usable=width-2*inset;
    const step=Math.min(maxSpacing[interval]??20,usable/Math.max(1,bars.length));
    const first=width-inset-step*(bars.length-0.5);
    const x=i=>first+i*step;
    const points=bars.map((b,i)=>({x:x(i),y:y(b.close)}));
    const indexAt=offset=>{
      if(!Number.isFinite(offset) || offset<first-step/2 || offset>points[points.length-1].x+step/2)return null;
      return Math.min(bars.length-1,Math.round((offset-first)/step));
    };
    const span=(bars.length-1)*step;
    const labels=Math.min(bars.length,1+Math.floor(span/(minutes[interval]?128:105)));
    const ticks=Array.from({length:labels},(_,i)=>labels===1?bars.length-1:Math.round(i*(bars.length-1)/(labels-1)));
    const index = Math.max(0,Math.min(bars.length-1,selected??bars.length-1));
    const bodyWidth = Math.min(12,Math.max(1,step*.66));
    let path="", candles="", dots="", hasCandles=false, hasCloses=false;
    for(let i=0;i<bars.length;i++) {
      const b=bars[i], pos=x(i).toFixed(2);
      if(complete(b)){
        hasCandles=true;
        const color=b.close>b.open?"#f2616d":b.close<b.open?"#5c9bff":"#758681";
        candles+='<path stroke="'+color+'" d="M'+pos+' '+y(b.high).toFixed(2)+'V'+y(b.low).toFixed(2)+'"/>'+
          '<rect fill="'+color+'" x="'+(x(i)-bodyWidth/2).toFixed(2)+'" y="'+Math.min(y(b.open),y(b.close)).toFixed(2)+
          '" width="'+bodyWidth.toFixed(2)+'" height="'+Math.max(1.2,Math.abs(y(b.open)-y(b.close))).toFixed(2)+'"/>';
      } else {
        hasCloses=true;
        // Use one vector path, with breaks between slices that have complete candle data.
        path+=(i>0&&!complete(bars[i-1])?"L":"M")+pos+" "+y(b.close).toFixed(2)+" ";
        if((!i||complete(bars[i-1])) && (i===bars.length-1||complete(bars[i+1]))) {
          dots+='<circle cx="'+pos+'" cy="'+y(b.close).toFixed(2)+'" r="2.1" fill="#299178"/>';
        }
      }
    }
    const guides = [fitTop,(fitTop+fitBottom)/2,fitBottom].map(value=>({y:y(value),label:digits.format(value)}));
    // Reveal across the occupied span, so a short right-aligned page grows from its own first bar.
    const clip = reveal<1 ? '<clipPath id="chartReveal"><rect width="'+Math.max(0,first-step/2+bars.length*step*reveal).toFixed(2)+'" height="'+height+'"/></clipPath>' : "";
    const dot = {x:x(index),y:y(bars[index].close)};
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'" preserveAspectRatio="none">'+
      (/^#[0-9a-f]{6}$/i.test(background) ? '<rect width="'+width+'" height="'+height+'" fill="'+background+'"/>' : '')+
      guides.map(g=>'<path d="M0 '+g.y.toFixed(2)+'H'+width+'" stroke="#78928b" stroke-opacity=".35"/>').join("")+
      clip+(clip?'<g clip-path="url(#chartReveal)">':'')+
      candles+(path ? '<path d="'+path+'" fill="none" stroke="#299178" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' : "")+dots+
      (clip?'</g>':'')+
      (selected!=null ? '<path d="M'+dot.x.toFixed(2)+' 0V'+height+'" stroke="#907845" stroke-width="1"/>' : "")+
      (selected!=null ? '<circle cx="'+dot.x.toFixed(2)+'" cy="'+dot.y.toFixed(2)+'" r="3" fill="#927134"/>' : "")+'</svg>';
    return {svg,guides,high,low,top:fitTop,bottom:fitBottom,index,hasCandles,hasCloses,points,indexAt,ticks,step,width,height};
  }
  /**
   * Chart.js-like transition: the price range eases from the previous chart's range to the new one,
   * and on an interval or symbol change the bars are revealed from the left. frame(motion) draws one step;
   * the last call is always the exact final chart. Returns a cancel function.
   */
  function animate(previous, next, kind, frame, duration=420) {
    const still=typeof matchMedia==="function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const raf=typeof requestAnimationFrame==="function" ? requestAnimationFrame : null;
    if(!next || kind==="none" || still || !raf || (!previous && kind!=="enter")){frame(null);return ()=>{};}
    const from=previous && Number.isFinite(previous.top) ? previous : {top:next.top,bottom:next.bottom};
    const ease=t=>1-Math.pow(1-t,3);
    let start=null, stopped=false;
    const step=now=>{
      if(stopped)return;
      start??=now;
      const t=Math.min(1,(now-start)/duration), p=ease(t);
      if(t>=1){frame(null);return;}
      frame({top:from.top+(next.top-from.top)*p,bottom:from.bottom+(next.bottom-from.bottom)*p,reveal:kind==="enter"?0.08+0.92*p:1});
      raf(step);
    };
    raf(step);
    return ()=>{stopped=true;};
  }
  function createPager(load,onChange) {
    let interval="1d", stack=[null], index=0, page=null, loading=false, error="", generation=0, lifetime=0;
    let visible=true, timer, failures=0;
    // A pager belongs to one symbol and session. Keep prior intervals and cursors ready when navigating back.
    const cache=new Map(), pending=new Map();
    const state=()=>({interval,page,loading,error,older:!!page?.nextBefore,newer:index>0});
    function schedule() {
      clearTimeout(timer);
      if(!visible || !page?.refreshAfterMs || failures>=3)return;
      timer=setTimeout(()=>fetchPage(stack[index],stack,index,true),Math.max(1000,page.refreshAfterMs)*2**failures);
    }
    function read(key,unit,cursor) {
      if(pending.has(key))return pending.get(key);
      const owner=lifetime;
      const task=(async()=>{
        const result=await load(unit,cursor);
        if(owner===lifetime){
          cache.delete(key);
          cache.set(key,{page:result,at:Date.now()});
          if(cache.size>32)cache.delete(cache.keys().next().value);
        }
        return result;
      })();
      pending.set(key,task);
      const clear=()=>{if(pending.get(key)===task)pending.delete(key);};
      task.then(clear,clear);
      return task;
    }
    async function fetchPage(cursor, nextStack, nextIndex, force=false) {
      clearTimeout(timer);
      const key=interval+":"+(cursor??""), entry=cache.get(key);
      const ticket=++generation;
      error="";
      if(entry) {
        page=entry.page;stack=nextStack;index=nextIndex;loading=false;
        const ttl=page.refreshAfterMs || (cursor?300000:minutes[interval]?25000:65000);
        if(!force && Date.now()-entry.at<ttl){onChange(state());schedule();return;}
      }
      loading=!entry && (!page || stack[index]!==cursor);
      if(!force || loading)onChange(state());
      try {
        const result=await read(key,interval,cursor);
        if(ticket!==generation)return;
        page=result;stack=nextStack;index=nextIndex;failures=0;
      }catch(e){if(ticket===generation){error=e instanceof Error?e.message:"차트 데이터를 조회할 수 없습니다.";failures++;}}
      finally{if(ticket===generation){loading=false;onChange(state());schedule();}}
    }
    return {
      state,
      select(value) {
        if(!Object.prototype.hasOwnProperty.call(intervals,value))return;
        if(value!==interval){page=null;stack=[null];index=0;failures=0;}
        interval=value;return fetchPage(null,[null],0);
      },
      latest(){return fetchPage(null,[null],0);},
      older(){
        if(loading||!page?.nextBefore)return;
        const cursor=page.nextBefore;
        if(stack.slice(0,index+1).includes(cursor))return;
        return fetchPage(cursor,[...stack.slice(0,index+1),cursor],index+1);
      },
      newer(){if(!loading && index>0)return fetchPage(stack[index-1],stack,index-1);},
      retry(){return fetchPage(stack[index],stack,index,true);},
      active(value){visible=value;schedule();},
      dispose(){++generation;++lifetime;clearTimeout(timer);pending.clear();cache.clear();}
    };
  }
  function watchBook(read, publish, isOpen) {
    let active=false, disposed=false, busy=false, timer, failures=0, last=null;
    async function refresh(){
      if(disposed||!active||busy)return;
      clearTimeout(timer);
      busy=true;
      let delay=3000;
      try {
        const value=await read();
        if(disposed)return;
        failures=0;
        const previous = value.notice && !value.asOf && last?.asOf && value.refreshAfterMs!==0;
        last=previous ? {...last,notice:value.notice} : value;
        publish(last, previous?"이전 수신값을 표시하고 있습니다.":"");
        delay=value.refreshAfterMs ?? 3000;
      }catch(e){
        if(disposed)return;
        failures++;
        publish(last,(last?.asOf?"이전 수신값 · ":"")+(e instanceof Error?e.message:"호가 수신 대기")+" · 재연결 중");
        delay=Math.min(30000,2000*2**Math.min(failures-1,4));
      }finally{
        busy=false;
        if(!disposed && active && delay>0){
          timer=setTimeout(refresh,isOpen()===false?Math.max(delay,30000):Math.max(750,delay));
        }
      }
    }
    return {
      refresh,
      active(value){active=value;clearTimeout(timer);if(active)void refresh();},
      dispose(){disposed=true;clearTimeout(timer);}
    };
  }
  // Date labels under the chart: each label is centred on its bar but kept inside the chart, and a label whose box would
  // touch the next one is dropped, keeping the newest. labelWidth(i) is the label's width in pixels.
  function placeTicks(ticks, points, width, labelWidth, gap = 8) {
    const kept = [];
    for (let k = ticks.length - 1; k >= 0; k--) {
      const i = ticks[k], w = Math.min(labelWidth(i), width);
      const left = Math.max(0, Math.min(width - w, points[i].x - w / 2));
      if (kept.length && left + w + gap > kept[0].left) continue;
      kept.unshift({ index: i, left, width: w, align: left === 0 ? "start" : left + w === width ? "end" : "middle" });
    }
    return kept;
  }
  /*
   * Continuous chart. One history buffer per interval: the newest page first, older pages are
   * prepended while the view nears the left edge, and refreshes merge into the newest bars.
   * The view never jumps between pages: it is a bar spacing and an offset over the whole buffer.
   */
  function createSeries(load, onChange) {
    let interval="1d", bars=[], nextBefore=null, loading=false, loadingOlder=false, error="", source="", notice="";
    let refreshAfterMs=0, epoch=0, ticket=0, timer, visible=true, failures=0, disposed=false;
    const saved=new Map();
    const state=()=>({interval,bars,loading,loadingOlder,hasOlder:!!nextBefore,error,source,notice,refreshAfterMs});
    const emit=()=>{if(!disposed)onChange(state());};
    function schedule(){
      clearTimeout(timer);
      if(disposed||!visible||!refreshAfterMs||failures>=3)return;
      timer=setTimeout(()=>void refresh(),Math.max(1000,refreshAfterMs)*2**failures);
    }
    function save(){if(bars.length)saved.set(interval,{bars,nextBefore,source,notice,at:Date.now()});}
    // The newest page replaces the bars it covers; older bars already loaded stay in place.
    function merge(fresh){
      if(!fresh.length)return bars;
      const first=fresh[0].at;
      const kept=bars.filter(b=>b.at<first);
      return kept.length?kept.concat(fresh):fresh.slice();
    }
    async function refresh(){
      const mine=++ticket, owner=epoch;
      clearTimeout(timer);
      if(!bars.length){loading=true;emit();}
      try{
        const page=await load(interval,null);
        if(owner!==epoch||mine!==ticket)return;
        const hadOlder=bars.length && page.bars.length && bars[0].at<page.bars[0].at;
        bars=merge(page.bars||[]);
        if(!hadOlder)nextBefore=page.nextBefore??null;
        source=page.source||"";notice=page.notice||"";refreshAfterMs=page.refreshAfterMs||0;error="";failures=0;
      }catch(e){
        if(owner!==epoch||mine!==ticket)return;
        error=e instanceof Error?e.message:"차트 데이터를 조회할 수 없습니다.";failures++;
      }finally{
        if(owner===epoch&&mine===ticket){loading=false;emit();schedule();}
      }
    }
    async function loadOlder(){
      if(loadingOlder||!nextBefore||disposed)return;
      const owner=epoch, cursor=nextBefore;
      loadingOlder=true;emit();
      try{
        const page=await load(interval,cursor);
        if(owner!==epoch)return;
        const first=bars[0]?.at;
        const older=(page.bars||[]).filter(b=>!first||b.at<first);
        bars=older.concat(bars);
        nextBefore=page.nextBefore && page.nextBefore!==cursor && older.length?page.nextBefore:null;
      }catch(e){
        if(owner===epoch)error=e instanceof Error?e.message:"이전 구간을 조회할 수 없습니다.";
      }finally{
        if(owner===epoch){loadingOlder=false;emit();}
      }
    }
    return {
      state, refresh, loadOlder,
      select(value){
        if(!Object.prototype.hasOwnProperty.call(intervals,value))return;
        if(value===interval && bars.length)return refresh();
        save();epoch++;interval=value;failures=0;loadingOlder=false;error="";
        const cached=saved.get(value);
        bars=cached?.bars??[];nextBefore=cached?.nextBefore??null;source=cached?.source??"";notice=cached?.notice??"";
        refreshAfterMs=0;emit();
        return refresh();
      },
      active(value){visible=value;schedule();},
      dispose(){disposed=true;epoch++;clearTimeout(timer);saved.clear();},
    };
  }
  // Bar spacing in pixels and offset in bars: offset 0 puts the newest bar at the right edge,
  // a positive offset leaves empty slots on the right, a negative one scrolls back into history.
  const spacingLimits={min:1.5,max:48};
  const defaultSpacing={"1m":7,"5m":7,"15m":8,"1h":8,"1d":9,"1w":11,"1mo":14,"1y":24};
  function initialView(count, width, interval="1d") {
    const fit=count?width/(count+3):defaultSpacing[interval];
    return {spacing:Math.max(spacingLimits.min,Math.min(defaultSpacing[interval]??9,Math.max(fit,4))),offset:2};
  }
  function clampView(view, count, width) {
    const spacing=Math.max(spacingLimits.min,Math.min(spacingLimits.max,view.spacing));
    const slots=width/spacing;
    const low=-(Math.max(1,count)-3), high=Math.max(2,slots*0.5);
    return {spacing,offset:Math.max(Math.min(low,high),Math.min(high,view.offset))};
  }
  const barX=(view,count,width,i)=>width-(count-1-i+view.offset+0.5)*view.spacing;
  function indexAtX(view,count,width,x){
    const i=Math.round(count-1-((width-x)/view.spacing-view.offset-0.5));
    return i>=0&&i<count?i:null;
  }
  function visibleRange(view,count,width){
    if(!count)return {from:0,to:-1};
    const left=count-1-(width/view.spacing-view.offset-0.5), right=count-1+view.offset+0.5;
    return {from:Math.max(0,Math.floor(left)),to:Math.min(count-1,Math.ceil(right))};
  }
  function panView(view,count,width,dx){return clampView({spacing:view.spacing,offset:view.offset-dx/view.spacing},count,width);}
  // Zooming keeps the bar under the anchor (cursor or right edge) where it is.
  function zoomView(view,count,width,factor,anchor=width){
    const logical=count-1-((width-anchor)/view.spacing-view.offset-0.5);
    const spacing=Math.max(spacingLimits.min,Math.min(spacingLimits.max,view.spacing*factor));
    return clampView({spacing,offset:(width-anchor)/spacing-0.5-(count-1-logical)},count,width);
  }
  const whole=b=>[b.open,b.high,b.low,b.close].every(Number.isFinite)&&b.low<=Math.min(b.open,b.close)&&b.high>=Math.max(b.open,b.close);
  function priceRange(bars,from,to){
    let high=-Infinity,low=Infinity,volume=0;
    for(let i=Math.max(0,from);i<=Math.min(bars.length-1,to);i++){
      const b=bars[i];
      const h=whole(b)?b.high:b.close, l=whole(b)?b.low:b.close;
      if(Number.isFinite(h)&&h>high)high=h;
      if(Number.isFinite(l)&&l<low)low=l;
      if(Number.isFinite(b.volume)&&b.volume>volume)volume=b.volume;
    }
    if(!Number.isFinite(high))return null;
    const margin=(high-low)*0.08||Math.max(Math.abs(high)*0.004,0.01);
    return {top:high+margin,bottom:Math.max(0,low-margin),volume};
  }
  function priceTicks(top,bottom,height,spacing=56){
    const span=top-bottom;
    if(!(span>0)||height<20)return [];
    const raw=span/Math.max(2,Math.floor(height/spacing));
    const power=10**Math.floor(Math.log10(raw)), unit=[1,2,2.5,5,10].map(m=>m*power).find(v=>v>=raw)??10*power;
    const ticks=[];
    for(let v=Math.ceil(bottom/unit)*unit;v<=top+1e-9;v+=unit)ticks.push(Number(v.toPrecision(12)));
    return ticks;
  }
  // Date labels at a fixed bar stride counted from the newest bar, so they stay put while the
  // view moves and when older history is prepended.
  function timeTicks(view,count,width,minGap=96){
    const {from,to}=visibleRange(view,count,width);
    const stride=Math.max(1,Math.ceil(minGap/view.spacing));
    const ticks=[];
    for(let i=to;i>=from;i--)if((count-1-i)%stride===0)ticks.push(i);
    return ticks.reverse();
  }
  // Inertia after a drag, like a native list: velocity in px/ms decays with a fixed time constant.
  function glide(velocity,step,done,tau=325){
    const raf=typeof requestAnimationFrame==="function"?requestAnimationFrame:fn=>setTimeout(()=>fn(Date.now()),16);
    if(Math.abs(velocity)<0.05){done();return ()=>{};}
    let last=null,stopped=false,moved=0;
    const amplitude=velocity*tau;
    const frame=now=>{
      if(stopped)return;
      last??=now;
      const t=now-last, target=amplitude*(1-Math.exp(-t/tau));
      const delta=target-moved;moved=target;
      if(Math.abs(amplitude-target)<0.5||t>2500){step(amplitude-moved+delta);done();return;}
      step(delta);raf(frame);
    };
    raf(frame);
    return ()=>{stopped=true;};
  }
  // Eases a value toward a target each frame; used for the price scale so autoscale never snaps.
  function ease(current,target,factor=0.28){
    if(!current)return target;
    const next={};
    for(const k of Object.keys(target)){
      const d=target[k]-current[k];
      next[k]=Math.abs(d)<=Math.max(Math.abs(target[k])*1e-4,1e-9)?target[k]:current[k]+d*factor;
    }
    return next;
  }
  const palette={up:"#f2616d",down:"#5c9bff",flat:"#8a9bb0",line:"#77e5cc",grid:"rgba(120,146,170,0.14)",axis:"#9fb3c8",cross:"rgba(232,240,248,0.45)",
    upVolume:"rgba(242,97,109,0.32)",downVolume:"rgba(92,155,255,0.32)",label:"#e8f0f8"};
  function candleColor(b,prev){
    if(whole(b))return b.close>b.open?palette.up:b.close<b.open?palette.down:palette.flat;
    return prev&&b.close<prev.close?palette.down:palette.up;
  }
  /*
   * Browser chart on a canvas: drag to pan with inertia, wheel or pinch-free trackpad to zoom
   * around the cursor, drag the date axis to zoom, double-click for the newest bars. Everything
   * is redrawn each animation frame from the same series and view model as the Windows app.
   */
  function mountChart(host, {load, market, isOpen=()=>true, onState=()=>{}}) {
    host.innerHTML='<div class="kc" tabindex="0" role="img"><canvas></canvas><div class="kc-legend" aria-hidden="true"></div>'+
      '<div class="kc-older" hidden>이전 기록 불러오는 중…</div></div>';
    const box=host.firstElementChild, canvas=box.querySelector("canvas"), ctx=canvas.getContext("2d");
    const legend=box.querySelector(".kc-legend"), older=box.querySelector(".kc-older");
    const axisW=76, dateH=24, still=typeof matchMedia==="function"&&matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w=0,h=0,dpr=1,view=null,range=null,key="",hover=null,drag=null,stopGlide=null,frameId=0,gliding=false,disposed=false,refreshTimer;
    const series=createSeries(load,s=>{onState(s);if(s.bars.length&&key!==s.interval){key=s.interval;view=null;range=null;}schedule();});
    const fmtPrice=v=>{const a=Math.abs(v);return new Intl.NumberFormat("ko-KR",{maximumFractionDigits:a>=1000?0:a>=10?2:4}).format(v);};
    const compact=new Intl.NumberFormat("ko-KR",{notation:"compact",maximumFractionDigits:1});
    const area=()=>{const pw=Math.max(1,w-axisW), ph=Math.max(1,h-dateH), volH=Math.round(ph*0.2);return {pw,ph,volH,priceH:ph-volH};};
    function resize(){
      const r=box.getBoundingClientRect();
      w=Math.max(1,Math.round(r.width));h=r.width>840?360:280;dpr=window.devicePixelRatio||1;
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);canvas.style.width=w+"px";canvas.style.height=h+"px";
      schedule();
    }
    const observer=new ResizeObserver(resize);observer.observe(box);
    function schedule(){if(!frameId&&!disposed)frameId=requestAnimationFrame(frame);}
    function frame(){
      frameId=0;
      const s=series.state(), bars=s.bars, n=bars.length, {pw}=area();
      if(!n||!w){paint(s);return;}
      view=clampView(view??initialView(n,pw,s.interval),n,pw);
      const vis=visibleRange(view,n,pw), target=priceRange(bars,vis.from,vis.to);
      const settled=!target||(range&&target.top===range.top&&target.bottom===range.bottom&&target.volume===range.volume);
      if(target)range=still?target:ease(range,target,0.3);
      if(s.hasOlder&&!s.loadingOlder&&vis.from<Math.max(30,vis.to-vis.from))void series.loadOlder();
      paint(s);
      if(!settled||gliding||drag)schedule();
    }
    function paint(s){
      const bars=s.bars, n=bars.length, {pw,ph,volH,priceH}=area();
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      older.hidden=!s.loadingOlder;
      if(!n||!view||!range){legend.textContent=s.loading?"차트 조회 중":s.error?"차트 조회 대기 · "+s.error:"이 종목의 관측 자료가 없습니다.";return;}
      const span=Math.max(1e-9,range.top-range.bottom), y=p=>(range.top-p)*priceH/span;
      const x=i=>barX(view,n,pw,i), vis=visibleRange(view,n,pw);
      ctx.font="11px system-ui, sans-serif";ctx.textBaseline="middle";
      // Grid
      ctx.fillStyle=palette.grid;
      const ticks=priceTicks(range.top,range.bottom,priceH);
      for(const t of ticks)ctx.fillRect(0,Math.round(y(t)),pw,1);
      const dates=timeTicks(view,n,pw,minutes[s.interval]?120:96);
      for(const i of dates)ctx.fillRect(Math.round(x(i)),0,1,ph);
      ctx.fillStyle="rgba(120,146,170,0.22)";ctx.fillRect(0,priceH,pw,1);ctx.fillRect(pw,0,1,h);ctx.fillRect(0,ph,w,1);
      // Candles and volume, only the visible ones
      ctx.save();ctx.beginPath();ctx.rect(0,0,pw,ph);ctx.clip();
      const body=Math.max(1,Math.min(view.spacing*0.7,26)), kv=volH*0.92/Math.max(1,range.volume);
      for(let i=vis.from;i<=vis.to;i++){
        const b=bars[i], cx=x(i), color=candleColor(b,bars[i-1]);
        if(Number.isFinite(b.volume)&&b.volume>0){
          const vh=Math.max(1,b.volume*kv);ctx.fillStyle=color===palette.down?palette.downVolume:palette.upVolume;
          ctx.fillRect(cx-body/2,ph-vh,body,vh);
        }
        ctx.fillStyle=color;
        if(whole(b)){
          const hi=y(b.high),lo=y(b.low),top=Math.min(y(b.open),y(b.close)),bh=Math.max(1,Math.abs(y(b.open)-y(b.close)));
          if(view.spacing>=3){ctx.fillRect(Math.round(cx)-0.5+0.5,hi,1,Math.max(1,lo-hi));ctx.fillRect(cx-body/2,top,body,bh);}
          else ctx.fillRect(cx-body/2,hi,body,Math.max(1,lo-hi));
        }else{ctx.fillStyle=palette.line;ctx.fillRect(cx-Math.max(1.5,body/2),y(b.close)-1.5,Math.max(3,body),3);}
      }
      ctx.restore();
      // Axes text
      ctx.fillStyle=palette.axis;ctx.textAlign="left";
      for(const t of ticks){const ty=y(t);if(ty>8&&ty<priceH-8)ctx.fillText(fmtPrice(t),pw+8,ty);}
      if(range.volume>0)ctx.fillText(compact.format(range.volume),pw+8,priceH+10);
      ctx.textAlign="center";
      let lastRight=Infinity;
      for(let k=dates.length-1;k>=0;k--){
        const i=dates[k], label=timeLabel(bars[i].at,s.interval,market), lw=ctx.measureText(label).width+10;
        const cx=Math.max(lw/2,Math.min(pw-lw/2,x(i)));
        if(cx+lw/2>lastRight)continue;
        ctx.fillText(label,cx,ph+dateH/2);lastRight=cx-lw/2;
      }
      // Last price line and tag
      const last=bars[n-1], prevLast=bars[n-2], lastColor=prevLast&&last.close<prevLast.close?palette.down:palette.up, ly=y(last.close);
      if(ly>=0&&ly<=priceH){
        ctx.save();ctx.globalAlpha=0.6;ctx.strokeStyle=lastColor;ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(0,Math.round(ly)+0.5);ctx.lineTo(pw,Math.round(ly)+0.5);ctx.stroke();ctx.restore();
        tag(fmtPrice(last.close),pw+2,ly,lastColor);
      }
      // Crosshair
      const hi=hover?indexAtX(view,n,pw,hover.x):null;
      if(hover&&hi!=null){
        const cx=x(hi);
        ctx.save();ctx.strokeStyle=palette.cross;ctx.setLineDash([4,4]);ctx.beginPath();
        ctx.moveTo(Math.round(cx)+0.5,0);ctx.lineTo(Math.round(cx)+0.5,ph);
        if(hover.y<=priceH){ctx.moveTo(0,Math.round(hover.y)+0.5);ctx.lineTo(pw,Math.round(hover.y)+0.5);}
        ctx.stroke();ctx.restore();
        if(hover.y<=priceH)tag(fmtPrice(range.top-hover.y*span/priceH),pw+2,hover.y,"#2f4766");
        const label=timeLabel(bars[hi].at,s.interval,market,true), lw=ctx.measureText(label).width+14;
        const lx=Math.max(0,Math.min(pw-lw,cx-lw/2));
        ctx.fillStyle="#2f4766";roundRect(lx,ph+2,lw,dateH-4,4);ctx.fillStyle="#fff";ctx.textAlign="center";ctx.fillText(label,lx+lw/2,ph+dateH/2);
      }
      const item=bars[hi??n-1], prev=bars[(hi??n-1)-1], change=prev?item.close-prev.close:null;
      const sign=change!=null&&change<0?"down":"up";
      legend.innerHTML='<span class="kc-time">'+timeLabel(item.at,s.interval,market,true)+(minutes[s.interval]?(market==="US"?" 뉴욕":" KST"):"")+'</span>'+
        (item.open!=null?'<span>시 <b>'+digits.format(item.open)+'</b></span>':'')+(item.high!=null?'<span>고 <b>'+digits.format(item.high)+'</b></span>':'')+
        (item.low!=null?'<span>저 <b>'+digits.format(item.low)+'</b></span>':'')+'<span>종 <b class="'+sign+'">'+digits.format(item.close)+'</b></span>'+
        (change!=null?'<b class="'+sign+'">'+(change>=0?"+":"")+digits.format(change)+' ('+(change>=0?"+":"")+(change/prev.close*100).toFixed(2)+'%)</b>':'')+
        (Number.isFinite(item.volume)?'<span>거래량 <b>'+compact.format(item.volume)+'</b></span>':'');
      box.setAttribute("aria-label",intervals[s.interval]+"봉 가격 차트 "+n+"개. 끌어서 이동, 휠로 확대·축소, 방향키로 봉 조회");
    }
    function tag(text,left,cy,color){
      const th=18, ty=Math.max(0,Math.min(area().priceH-th,cy-th/2));
      ctx.fillStyle=color;roundRect(left,ty,axisW-4,th,4);ctx.fillStyle="#fff";ctx.textAlign="left";ctx.font="bold 11px system-ui, sans-serif";
      ctx.fillText(text,left+5,ty+th/2);ctx.font="11px system-ui, sans-serif";
    }
    function roundRect(x0,y0,ww,hh,r){ctx.beginPath();ctx.moveTo(x0+r,y0);ctx.arcTo(x0+ww,y0,x0+ww,y0+hh,r);ctx.arcTo(x0+ww,y0+hh,x0,y0+hh,r);ctx.arcTo(x0,y0+hh,x0,y0,r);ctx.arcTo(x0,y0,x0+ww,y0,r);ctx.fill();}
    const n=()=>series.state().bars.length;
    function halt(){stopGlide?.();stopGlide=null;gliding=false;}
    function local(e){const r=box.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
    box.addEventListener("pointerdown",e=>{
      if(e.button!==0||!view)return;
      halt();const p=local(e), {ph}=area();
      drag={id:e.pointerId,x0:p.x,view,mode:p.y>ph?"zoom":"pan",samples:[{x:p.x,t:performance.now()}],moved:false};
      box.setPointerCapture(e.pointerId);box.focus({preventScroll:true});
    });
    box.addEventListener("pointermove",e=>{
      const p=local(e);
      if(drag&&drag.id===e.pointerId){
        const dx=p.x-drag.x0, {pw}=area();
        if(Math.abs(dx)>3)drag.moved=true;
        drag.samples.push({x:p.x,t:performance.now()});if(drag.samples.length>6)drag.samples.shift();
        view=drag.mode==="pan"?panView(drag.view,n(),pw,dx):zoomView(drag.view,n(),pw,Math.exp(dx*0.008),pw);
        hover=drag.mode==="pan"?null:hover;schedule();return;
      }
      if(e.pointerType!=="touch"){const {pw}=area();hover=p.x<pw?p:null;schedule();}
    });
    box.addEventListener("pointerup",e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const d=drag;drag=null;
      if(!d.moved){hover=local(e);schedule();return;}
      if(d.mode!=="pan"||still)return;
      const a=d.samples[0], b=d.samples[d.samples.length-1], dt=Math.max(1,b.t-a.t), v=dt>140||performance.now()-b.t>80?0:(b.x-a.x)/dt;
      gliding=true;
      stopGlide=glide(v,dx=>{view=panView(view,n(),area().pw,dx);schedule();},()=>{gliding=false;stopGlide=null;});
      schedule();
    });
    box.addEventListener("pointercancel",()=>{drag=null;});
    box.addEventListener("pointerleave",e=>{if(!drag&&e.pointerType!=="touch"){hover=null;schedule();}});
    box.addEventListener("wheel",e=>{
      if(!view)return;
      e.preventDefault();halt();
      const p=local(e), {pw}=area();
      if(Math.abs(e.deltaX)>Math.abs(e.deltaY))view=panView(view,n(),pw,-e.deltaX);
      else view=zoomView(view,n(),pw,Math.exp(-e.deltaY*(e.deltaMode===1?0.05:0.0015)),Math.min(pw,p.x));
      schedule();
    },{passive:false});
    box.addEventListener("dblclick",()=>api.latest());
    box.addEventListener("keydown",e=>{
      if(!view||!n())return;
      const {pw}=area(), count=n();
      if(e.key==="+"||e.key==="="){api.zoom(1.25);}
      else if(e.key==="-"){api.zoom(0.8);}
      else if(e.key==="Home"){api.latest();}
      else if(e.key==="Escape"){hover=null;}
      else if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
        const cur=hover?indexAtX(view,count,pw,hover.x)??count-1:count-1;
        const next=Math.max(0,Math.min(count-1,cur+(e.key==="ArrowRight"?1:-1)));
        let px=barX(view,count,pw,next);
        if(px<view.spacing*2||px>pw-view.spacing*2){view=panView(view,count,pw,px<view.spacing*2?view.spacing*3:-view.spacing*3);px=barX(view,count,pw,next);}
        hover={x:px,y:(range.top-series.state().bars[next].close)*area().priceH/Math.max(1e-9,range.top-range.bottom)};
      }else return;
      e.preventDefault();schedule();
    });
    box.addEventListener("blur",()=>{hover=null;schedule();});
    function plan(){
      clearInterval(refreshTimer);
      const s=series.state();
      refreshTimer=setInterval(()=>{if(!document.hidden&&isOpen()!==false)void series.refresh();},minutes[s.interval]?30000:75000);
    }
    const onVisible=()=>series.active(!document.hidden);
    document.addEventListener("visibilitychange",onVisible);
    const api={
      state:series.state,
      select(interval){halt();hover=null;const p=series.select(interval);plan();return p;},
      zoom(f){if(!view)return;halt();view=zoomView(view,n(),area().pw,f,area().pw);schedule();},
      latest(){if(!n())return;halt();view=initialView(n(),area().pw,series.state().interval);schedule();},
      refresh(){return series.refresh();},
      dispose(){disposed=true;halt();observer.disconnect();clearInterval(refreshTimer);document.removeEventListener("visibilitychange",onVisible);cancelAnimationFrame(frameId);series.dispose();host.replaceChildren();},
    };
    resize();
    return api;
  }
  return {intervals,minutes,timeLabel,plot,animate,placeTicks,createPager,watchBook,mountChart,
    createSeries,initialView,clampView,barX,indexAtX,visibleRange,panView,zoomView,priceRange,priceTicks,timeTicks,glide,ease,
    palette,candleColor,whole,spacingLimits};
})();
if(typeof module !== "undefined" && module.exports) module.exports = stockChart;
