"use strict";

// Shared by the browser and the Windows bundle. Pages are bounded by the server's exclusive cursor.
const stockChart = (() => {
  const intervals = {"1m":"1분","5m":"5분","15m":"15분","1h":"1시간","1d":"1일","1w":"1주","1mo":"1개월","1y":"1년"};
  const minutes = {"1m":1,"5m":5,"15m":15,"1h":60};
  const digits = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
  function timeLabel(at, interval, market, full = false) {
    if (!minutes[interval]) return interval === "1y" ? at.slice(0,4) : interval === "1mo" ? at.slice(0,7) : at.slice(0,10);
    return new Intl.DateTimeFormat("ko-KR", {
      timeZone:market === "US" ? "America/New_York" : "Asia/Seoul",
      month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false,
      ...(full ? {year:"numeric"} : {}),
    }).format(new Date(at));
  }
  function plot(bars, width, height, selected) {
    if (!bars.length || width < 8 || height < 8) return null;
    const complete = b=>[b.open,b.high,b.low,b.close].every(Number.isFinite) &&
      b.low <= Math.min(b.close,b.open) && b.high >= Math.max(b.close,b.open);
    const high = Math.max(...bars.map(b=>complete(b)?b.high:b.close));
    const low = Math.min(...bars.map(b=>complete(b)?b.low:b.close));
    const margin = (high-low)*0.10 || Math.max(Math.abs(high)*.002, .001);
    const top = high+margin, bottom = Math.max(0,low-margin);
    const y = n => 4+(height-8)*(top-n)/(top-bottom);
    const x = i => bars.length===1 ? width/2 : 4+(width-8)*i/(bars.length-1);
    const index = Math.max(0,Math.min(bars.length-1,selected??bars.length-1));
    const step = (width-8)/Math.max(1,bars.length-1);
    const bodyWidth = Math.min(12,Math.max(1,step*.66));
    let path="", candles="", dots="", hasCandles=false, hasCloses=false;
    for(let i=0;i<bars.length;i++) {
      const b=bars[i], pos=x(i).toFixed(2);
      if(complete(b)){
        hasCandles=true;
        const color=b.close>b.open?"#c95849":b.close<b.open?"#4383bf":"#758681";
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
    const guides = [top,(top+bottom)/2,bottom].map(value=>({y:y(value),label:digits.format(value)}));
    const dot = {x:x(index),y:y(bars[index].close)};
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'" preserveAspectRatio="none">'+
      guides.map(g=>'<path d="M0 '+g.y.toFixed(2)+'H'+width+'" stroke="#78928b" stroke-opacity=".35"/>').join("")+
      candles+(path ? '<path d="'+path+'" fill="none" stroke="#299178" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' : "")+dots+
      (selected!=null ? '<path d="M'+dot.x.toFixed(2)+' 0V'+height+'" stroke="#907845" stroke-width="1"/>' : "")+
      (selected!=null ? '<circle cx="'+dot.x.toFixed(2)+'" cy="'+dot.y.toFixed(2)+'" r="3" fill="#927134"/>' : "")+'</svg>';
    return {svg,guides,high,low,index,hasCandles,hasCloses};
  }
  function createPager(load,onChange) {
    let interval="1d", stack=[null], index=0, page=null, loading=false, error="", generation=0;
    const state=()=>({interval,page,loading,error,older:!!page?.nextBefore,newer:index>0});
    async function fetchPage(cursor, nextStack, nextIndex, fresh=false) {
      const ticket=++generation;
      loading=true;error="";
      if(fresh){stack=[null];index=0;page=null;}
      onChange(state());
      try {
        const result=await load(interval,cursor);
        if(ticket!==generation)return;
        page=result;stack=nextStack;index=nextIndex;
      }catch(e){if(ticket===generation)error=e instanceof Error?e.message:"차트 데이터를 조회할 수 없습니다.";}
      finally{if(ticket===generation){loading=false;onChange(state());}}
    }
    return {
      state,
      select(value) {
        if(!Object.prototype.hasOwnProperty.call(intervals,value))return;
        interval=value;
        return fetchPage(null,[null],0,true);
      },
      latest(){return fetchPage(null,[null],0);},
      older(){
        if(loading||!page?.nextBefore)return;
        const cursor=page.nextBefore;
        if(stack.slice(0,index+1).includes(cursor))return;
        return fetchPage(cursor,[...stack.slice(0,index+1),cursor],index+1);
      },
      newer(){if(!loading && index>0)return fetchPage(stack[index-1],stack,index-1);},
      retry(){return fetchPage(stack[index],stack,index);},
      dispose(){++generation;}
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
  return {intervals,minutes,timeLabel,plot,createPager,watchBook};
})();
if(typeof module !== "undefined" && module.exports) module.exports = stockChart;
