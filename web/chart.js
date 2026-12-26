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
    let active=false, disposed=false, busy=false, timer, failures=0, last=null, received=0;
    function previous() {
      const age=Date.now()-received;
      return last?.asOf && age>=0 && age<30000 && isOpen()!==false ? {...last,source:"cached"} : null;
    }
    async function refresh(){
      if(disposed||!active||busy)return;
      clearTimeout(timer);
      busy=true;
      let delay=3000;
      try {
        const value=await read();
        if(disposed||!active)return;
        failures=0;
        const prior=value.notice && !value.asOf && value.refreshAfterMs!==0 ? previous() : null;
        if(value.asOf)received=Date.now();
        last=prior ? {...prior,notice:value.notice} : value;
        publish(last, prior?"이전 수신값을 표시하고 있습니다.":"");
        delay=value.refreshAfterMs ?? 3000;
      }catch(e){
        if(disposed||!active)return;
        failures++;
        last=previous();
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
  function bookLabel(book) {
    return book.source==="cached"?"이전 호가":book.source==="stream"?"KIS 호가 구독 · 기준":"KIS 조회 · 수신";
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
  return {intervals,minutes,timeLabel,plot,animate,placeTicks,createPager,watchBook,bookLabel};
})();
if(typeof module !== "undefined" && module.exports) module.exports = stockChart;
