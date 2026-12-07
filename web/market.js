"use strict";
const marketView = (() => {
  let market = "KR", selected = "", search = "", matches = null, resultPage = 0, candidateCount = 6;
  let detail = null, book = null, sources = null, health = null, searchMessage = "", detailMessage = "", serial = 0, searchSerial = 0;
  let pager=null, bookWatch=null, chartTimer, chartPhase, selectedBar=null, bookError="", drag=null;
  let drawing=null, chartResize=null, hoverPoint=null, stopMotion=()=>{};
  const overviews={};
  const ticker = (symbol, label) => '<button class="market-symbol" type="button" data-market-symbol="' + esc(symbol) + '">' + esc(label) + "</button>";
  const external = (item) => {
    let url;
    try { url = new URL(item.url); } catch { return ""; }
    return url.protocol === "https:" ? '<a class="market-link" target="_blank" rel="noopener noreferrer" href="' +
      esc(url.href) + '">' + esc(item.title) + '</a>' : "";
  };
  function patch(id, markup) {
    const el = byId(id);
    if (el && el._marketMarkup !== markup) { el.innerHTML = markup; el._marketMarkup = markup; }
  }
  function stocks(s) {
    const items = new Map();
    for (const h of [...s.holdings, ...s.candidates, ...s.quotes]) {
      if (h.market !== market || h.currency === "POINT") continue;
      const prev = items.get(h.symbol);
      const q = h.currency && h.quality ? h : null;
      items.set(h.symbol, { ...prev, name:(h.name && h.name !== h.symbol ? h.name : prev?.name) || h.symbol, symbol:h.symbol,
        quote:q || prev?.quote });
    }
    if (!matches) return [...items.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol));
    return matches.map(x=>({ ...items.get(x.symbol),...x }));
  }
  function listPanel(s) {
    const rows = stocks(s), start = Math.min(resultPage, Math.max(0,Math.ceil(rows.length/12)-1))*12;
    const visible = rows.slice(start,start+12);
    const content = visible.length ? dataRows(["종목","현재가","수신 방식","기준 시각"],visible.map(x=>{
      const q=x.quote;
      return [ticker(x.symbol,x.name)+'<small class="market-code">'+esc(x.symbol)+'</small>',
        esc(q?fmt(q.price)+' '+q.currency:'—'),esc(q?.quality??'—'),esc(q?clock(q.sourceTime||q.asOf):'—')];
    })) : note(matches ? "일치하는 종목이 없습니다." : "보유·후보·시세 종목이 없습니다. 위에서 종목명 또는 코드를 검색하세요.");
    return panel(matches ? marketName(market)+" 종목 검색 결과" : marketName(market)+" 보유·후보·시세 종목",content+
      (rows.length>12 ? '<div class="controls market-pagination"><button type="button" data-market-step="-1"'+(start?'':' disabled')+
      '>이전</button><small>'+esc((start+1)+'–'+(start+visible.length)+' / '+rows.length)+'</small><button type="button" data-market-step="1"'+
      (start+12>=rows.length?' disabled':'')+'>다음</button></div>':""));
  }
  function candidates(s) {
    const list = s.candidates.filter(x=>x.market===market);
    return panel("장전 판단",list.length ? list.slice(0,candidateCount).map(c=>
      '<div class="row"><div>'+ticker(c.symbol,c.name||c.symbol)+'<small>'+esc(c.tradingDate+' · '+marketName(c.side)+' · '+c.reason)+'</small></div>'+
      detailButton("candidate",c.id,"판단 근거")+'</div>').join("")+
      (list.length>candidateCount?'<button type="button" data-market-more>이전 판단 더 보기</button>':'') : note("이 시장에 저장된 장전 판단이 없습니다."));
  }
  function chartShell() {
    return '<div class="chart-toolbar"><h4>가격 차트</h4><div id="chartIntervals" class="controls chart-intervals" role="group" aria-label="봉 간격">'+
      Object.entries(stockChart.intervals).map(([id,label])=>'<button type="button" data-chart-interval="'+id+'">'+label+'</button>').join("")+
      '</div></div><p id="chartPoint" class="chart-point"></p><div id="chartDrawing"></div>'+
      '<div class="controls chart-nav"><button type="button" data-chart-action="older">← 이전 구간</button>'+
      '<button type="button" data-chart-action="newer">다음 구간 →</button><button type="button" data-chart-action="latest">최신 구간</button></div>'+
      '<p class="meta" id="chartNotice" role="status"></p>';
  }
  const chartMarkup='<div class="chart-grid"><div id="pricePlot" role="img" tabindex="0" aria-describedby="chartPoint">'+
    '<div id="chartSurface"></div><div id="chartCross" aria-hidden="true" hidden><i></i><b></b><em></em></div>'+
    '<div id="barTip" aria-hidden="true" hidden><strong></strong><dl></dl></div></div><div id="chartAxis" aria-hidden="true" class="chart-axis"></div>'+
    '<div id="chartDates" class="chart-dates" aria-hidden="true"></div></div>';
  const priceFormat=new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
  const priceText=value=>Number.isFinite(value)?priceFormat.format(value):"—";
  function pointDetails(index){
    const bar=drawing.bars[index],interval=drawing.interval;
    const date=stockChart.timeLabel(bar.at,interval,market,true)+(stockChart.minutes[interval]?(market==="US"?" 뉴욕":" KST"):"");
    return {date,unit:market==="KR"?"KRW":"USD",fields:[["시가",priceText(bar.open)],["고가",priceText(bar.high)],
      ["저가",priceText(bar.low)],["종가",priceText(bar.close)],["거래량",Number.isFinite(bar.volume)?priceText(bar.volume)+"주":"—"]]};
  }
  function inspectBar(index, force=false){
    if(!drawing||(!force&&selectedBar===index))return;
    selectedBar=index;
    const active=index!==null,latest=drawing.bars.length-1,plot=drawing.plot;
    const {date,unit,fields}=pointDetails(active?index:latest);
    const cross=byId("chartCross"),tip=byId("barTip");
    cross.hidden=tip.hidden=!active;
    byId("chartPoint").textContent=(active?"선택 봉":"최근 봉")+" · "+date+" · "+
      fields.map(([k,v])=>k+" "+v+(k==="종가"?" "+unit:"")).join(" · ");
    if(!active)return;
    const {x,y}=plot.points[index];
    cross.style.setProperty("--cx",x+"px");cross.style.setProperty("--cy",y+"px");
    tip.firstElementChild.textContent=date+" · "+unit;
    tip.lastElementChild.innerHTML=fields.map(([k,v])=>"<dt>"+k+"</dt><dd>"+esc(v)+"</dd>").join("");
    const tipWidth=tip.offsetWidth;
    tip.style.left=Math.max(2,Math.min(plot.width-tipWidth-2,x+tipWidth+14>plot.width?x-tipWidth-12:x+12))+"px";
    tip.style.top=Math.max(2,Math.min(plot.height-tip.offsetHeight-2,y-tip.offsetHeight/2))+"px";
  }
  function showChart(){
    if(!pager || !byId("chartDrawing"))return;
    const st=pager.state(), bars=st.page?.bars??[], host=byId("chartDrawing");
    for(const el of byId("chartIntervals").children)el.setAttribute("aria-pressed",String(el.dataset.chartInterval===st.interval));
    for(const el of document.querySelectorAll("[data-chart-action]")){
      const action=el.dataset.chartAction;
      el.disabled=(st.loading && !st.page) || (action==="older"&&!st.older) || (action==="newer"&&!st.newer);
    }
    if(bars.length){
      patch("chartDrawing",chartMarkup);
      const el=byId("pricePlot"),width=el.clientWidth,height=width>=840?244:174;
      if(width>=8 && (drawing?.bars!==bars || drawing.interval!==st.interval || drawing.plot.width!==width || drawing.node!==el)){
        const oldTime=drawing?.interval===st.interval ? drawing.bars[selectedBar]?.at : null;
        const plot=stockChart.plot(bars,width,height,null,st.interval);
        // A new symbol or interval enters from the left; new data on the same chart rescales smoothly; a resize redraws at once.
        const kind=!drawing||drawing.interval!==st.interval||drawing.symbol!==selected?"enter":drawing.bars===bars?"none":
          drawing.plot.width!==width?"none":"update";
        const previous=drawing?.plot && drawing.plot.width===width ? drawing.plot : null;
        drawing={plot,bars,interval:st.interval,node:el,symbol:selected};
        el.setAttribute("aria-label",stockChart.intervals[st.interval]+'봉 '+bars.length+'개. 방향키로 봉 조회');
        stopMotion();
        const surface=byId("chartSurface");
        stopMotion=stockChart.animate(previous,plot,kind,motion=>{
          if(!motion){patch("chartSurface",plot.svg);return;}
          surface.innerHTML=stockChart.plot(bars,width,height,null,st.interval,undefined,motion).svg;surface._marketMarkup=null;
        });
        patch("chartAxis",plot.guides.map(g=>'<span>'+esc(g.label)+'</span>').join(""));
        const label=i=>stockChart.timeLabel(bars[i].at,st.interval,market);
        const ticks=stockChart.placeTicks(plot.ticks,plot.points,width,i=>label(i).length*7+4).map(t=>{
          const x=t.align==="start"?t.left:t.align==="end"?t.left+t.width:t.left+t.width/2;
          return '<text x="'+x.toFixed(2)+'" y="15" text-anchor="'+t.align+'">'+esc(label(t.index))+'</text>';
        }).join("");
        patch("chartDates",'<svg width="100%" height="20" viewBox="0 0 '+width+' 20">'+ticks+'</svg>');
        const current=oldTime?bars.findIndex(b=>b.at===oldTime):-1;
        inspectBar(hoverPoint?pointerIndex(hoverPoint):current>=0?current:null,true);
      }
    }else{
      drawing=null;selectedBar=null;
      patch("chartDrawing",note(st.loading || st.page?.refreshAfterMs?"차트 조회 중":st.error?"차트 조회 대기":"이 구간의 관측 자료가 없습니다."));
      byId("chartPoint").textContent="";
    }
    byId("chartNotice").textContent=[st.error,st.page?.source,st.page?.notice].filter(Boolean).join(" · ");
  }
  function scheduleChart() {
    clearTimeout(chartTimer);
    if(!pager||document.hidden||!selected)return;
    const s=pager.state();
    if(!s.loading&&!s.newer && marketIsOpen()!==false)
      chartTimer=setTimeout(()=>{if(!document.hidden && pager && !pager.state().newer)void pager.retry();},stockChart.minutes[s.interval]?30000:75000);
  }
  function marketIsOpen() {
    const phase=snapshot?.state?.find(x=>x.key==="session-"+market)?.value?.phase;
    return phase ? phase==="open" : undefined;
  }
  function bookMarkup() {
    if (!book) return note(bookError || "호가 조회 중");
    const levels=[...new Set([...book.asks,...book.bids].map(x=>x.level))].sort((a,b)=>a-b);
    const table = levels.length ? dataRows(["단계","매도 호가","매도 잔량","매수 호가","매수 잔량"], levels.map(n=>{
      const a=book.asks.find(x=>x.level===n), b=book.bids.find(x=>x.level===n);
      return [String(n),esc(fmt(a?.price)),esc(fmt(a?.quantity)),esc(fmt(b?.price)),esc(fmt(b?.quantity))];
    })) : "";
    return table+(book.notice?note(book.notice):"")+(bookError?note(bookError):"")+(book.asOf?note((book.source==="stream"?"KIS 실시간 구독":"KIS 조회")+" · "+clock(book.asOf)+" · "+(market==="KR"?"원":"USD")+" / 주"):"");
  }
  function sourceLinks(list) {
    return (list||[]).map(x=>'<div class="market-source">'+external(x)+(x.date?'<small>'+esc(x.date)+'</small>':'')+'</div>').join("");
  }
  // 재무 체력: ten checks from the latest annual statements. Reference only, no sector comparison.
  function bigMoney(v,unit){
    if(v==null)return "—";
    if(unit==="KRW"){const e=v/1e8;return (Math.abs(e)>=10000?(e/10000).toLocaleString("ko-KR",{maximumFractionDigits:1})+"조":e.toLocaleString("ko-KR",{maximumFractionDigits:0})+"억")+"원";}
    return new Intl.NumberFormat("ko-KR",{notation:"compact",maximumFractionDigits:1}).format(v)+" 달러";
  }
  function healthMarkup() {
    if (!health) return '<h4>재무 체력</h4>'+note("재무 자료 조회 중");
    const h=health.health, st=health.statements;
    if (!h) return '<h4>재무 체력</h4>'+note(health.notice||"재무 자료가 없습니다.");
    const mark={pass:"✓",warn:"△",fail:"✕",na:"–"};
    const grade=h.score==null?"":h.score>=70?"good":h.score>=40?"mid":"low";
    return '<h4>재무 체력</h4><div class="health-head"><span class="health-score '+grade+'">'+(h.score??"—")+'<small>/100</small></span><div>'+
      h.groups.map(g=>'<span class="chip">'+esc(g.group)+" "+(g.score??"—")+"</span>").join(" ")+'<p class="meta">'+esc(health.note)+"</p></div></div>"+
      '<ul class="health-checks">'+h.checks.map(c=>'<li class="'+c.state+'"><b>'+mark[c.state]+"</b> "+esc(c.group)+" · "+esc(c.label)+' <span class="health-value">'+esc(c.value)+'</span><small>'+esc(c.rule)+"</small></li>").join("")+"</ul>"+
      dataRows(["사업연도","매출","영업이익","순이익","자산","부채","자본"],st.years.map(y=>[String(y.year),bigMoney(y.revenue,st.unit),bigMoney(y.operatingIncome,st.unit),bigMoney(y.netIncome,st.unit),bigMoney(y.assets,st.unit),bigMoney(y.liabilities,st.unit),bigMoney(y.equity,st.unit)]))+
      note(st.source+" · "+st.basis+" · 수집 "+clock(health.fetchedAt));
  }
  function sourcesMarkup() {
    if (!sources) return note("공식 공시·재무자료 조회 중");
    const metrics=sources.metrics?.length ? dataRows(["항목","금액"],sources.metrics.map(x=>[esc(x.label),esc(x.value)]))+
      note((sources.period||"")+" 기준 · "+(sources.unit||"")):"";
    const news=(sources.news||[]).map(x=>({...x,date:x.date?.slice(0,10)}));
    return (news.length ? '<h4>관련 기사</h4>'+sourceLinks(news)+'<small>SBHNews · 기사 제목 원문 · '+
      external({title:"CC BY 4.0",url:"https://creativecommons.org/licenses/by/4.0/"})+'</small>' : "")+
      '<h4>최근 공시</h4>'+(sourceLinks(sources.filings)||note("확인된 회사별 공시 목록이 없습니다."))+
      '<h4>재무제표</h4>'+metrics+sourceLinks(sources.statements)+(sources.source?note(sources.source):"")+
      (sources.notice?note(sources.notice):"")+sourceLinks(sources.links);
  }
  function drawDetail(s) {
    const root=byId("marketSelected");
    if(!selected){root.replaceChildren();root.dataset.symbol="";return;}
    if(root.dataset.symbol!==selected){
      root.dataset.symbol=selected;
      root.innerHTML='<section class="panel"><div class="panel-head"><h2 id="marketStockTitle"></h2><button type="button" data-market-close>상세 닫기</button></div>'+
        '<div id="marketStockSummary"></div>'+chartShell()+'<div class="panel-head"><h4>호가</h4><button type="button" data-book-refresh>호가 새로고침</button></div>'+
        '<div id="marketBook"></div><div id="marketHealth"></div><div id="marketSources"></div></section>';
      chartResize?.disconnect();
      chartResize=new ResizeObserver(()=>{if(pager)showChart();});
      chartResize.observe(byId("chartDrawing"));
    }
    const q=s.quotes.find(q=>q.market===market && q.symbol===selected) || detail?.quote;
    byId("marketStockTitle").textContent=detail?.name || stocks(s).find(x=>x.symbol===selected)?.name || selected;
    patch("marketStockSummary", row(selected,detail?.exchange || marketName(market),q?fmt(q.price)+' '+(market==="KR"?"KRW":"USD"):"현재가 대기")+
      (q?note(q.quality+" · "+clock(q.sourceTime||q.asOf)):"")+(detailMessage?note(detailMessage):""));
    showChart();patch("marketBook",bookMarkup());patch("marketHealth",healthMarkup());patch("marketSources",sourcesMarkup());
    const phase=marketIsOpen();
    if(phase!==chartPhase){chartPhase=phase;if(phase && !document.hidden)void bookWatch?.refresh();scheduleChart();}
  }
  function draw(root,s) {
    if (!root.querySelector("#marketList")) {
      root.innerHTML='<div class="market-workspace"><div class="controls" id="marketTabs" role="group" aria-label="시장"></div>'+
        '<form id="marketSearch" class="market-search"><label for="marketTerm">종목명 또는 코드</label><div class="controls">'+
        '<input id="marketTerm" maxlength="80" placeholder="예: 삼성전자, AAPL"><button type="submit">검색</button>'+
        '<button type="button" data-market-clear>검색 해제</button></div></form><p class="meta" role="status" id="marketMessage"></p>'+
        '<div id="marketSelected"></div><div id="marketOverview"></div><div id="marketList"></div><div id="marketCandidates"></div><div id="marketNews"></div></div>';
      byId("marketTerm").value=search;
    }
    patch("marketTabs",["KR","US"].map(m=>'<button type="button" aria-pressed="'+(m===market)+'" data-stock-market="'+m+'">'+(m==="KR"?"국내":"해외 · 미국")+'</button>').join(""));
    byId("marketMessage").textContent=searchMessage;
    loadOverview();patch("marketOverview",overviewView.markup(overviews[market]));overviewView.paint(document.getElementById("marketOverview"));
    drawDetail(s);patch("marketList",listPanel(s));patch("marketCandidates",candidates(s));
    patch("marketNews",s.news?.length?'<details class="panel"><summary>세계 시장 자료</summary>'+s.news.slice(0,8).map(n=>
      '<div class="row"><div><strong>'+esc(n.title)+'</strong><small>'+esc(clock(n.asOf))+'</small></div>'+detailButton("news",n.id,"자료 열기")+'</div>').join("")+'</details>':"");
  }
  // The server caches the overview for 10 minutes; ask again after 5 so a fresh one appears soon after.
  function loadOverview(){
    const m=market,cur=overviews[m];
    if(cur?.loading||(cur&&Date.now()-cur.at<300000))return;
    overviews[m]={...cur,loading:true,at:cur?.at??0};
    void request("/api/market-overview/"+m).then(data=>{overviews[m]={data,at:Date.now()};})
      .catch(e=>{overviews[m]={...overviews[m],loading:false,error:e.message,at:Date.now()};}).finally(refreshView);
  }
  function refreshView() { if(page==="markets" && snapshot) draw(byId("data"),snapshot); }
  function stopDetail(){
    ++serial;clearTimeout(chartTimer);stopMotion();pager?.dispose();pager=null;bookWatch?.dispose();bookWatch=null;
    chartResize?.disconnect();chartResize=null;drawing=null;drag=null;hoverPoint=null;
    selected="";selectedBar=null;bookError="";chartPhase=undefined;detail=book=sources=health=null;detailMessage="";
  }
  function leave(){stopDetail();++searchSerial;searchMessage="";}
  function reset(){leave();market="KR";matches=null;search="";resultPage=0;candidateCount=6;}
  function openSymbol(symbol) {
    stopDetail();
    const id=serial,path="/api/market/"+market+"/"+encodeURIComponent(symbol);
    selected=symbol;
    pager=stockChart.createPager((interval,before)=>request(path+"/chart?interval="+interval+(before?"&before="+encodeURIComponent(before):"")),()=>{showChart();scheduleChart();});
    refreshView();void pager.select("1d");
    byId("marketSelected")?.scrollIntoView({block:"nearest"});
    bookWatch=stockChart.watchBook(()=>request(path+"/book"),(value,error)=>{
      if(id===serial){book=value;bookError=error;patch("marketBook",bookMarkup());}
    },marketIsOpen);
    bookWatch.active(!document.hidden);
    void request(path+"?history=0").then(r=>{if(id===serial)detail=r;}).catch(e=>{if(id===serial)detailMessage=e.message;}).finally(refreshView);
    void request(path+"/sources").then(r=>{if(id===serial)sources=r;}).catch(e=>{if(id===serial)sources={notice:e.message};}).finally(refreshView);
    void request(path+"/health").then(r=>{if(id===serial)health=r;}).catch(e=>{if(id===serial)health={notice:e.message};}).finally(refreshView);
  }
  document.addEventListener("input",e=>{ if(e.target.id==="marketTerm")search=e.target.value; });
  document.addEventListener("submit",async e=>{
    if(e.target.id!=="marketSearch")return;
    e.preventDefault(); const id=++searchSerial; const query=search.trim();
    if(!query) { matches=null;searchMessage="";resultPage=0;refreshView();return; }
    searchMessage="종목 검색 중";refreshView();
    try {
      const out=await request("/api/market/"+market+"?q="+encodeURIComponent(query));
      if(id!==searchSerial)return;
      matches=out.items;resultPage=0;searchMessage="검색 결과 "+matches.length+"종목"+(matches.length===30?" · 최대 30개":"");
    }catch(error){if(id!==searchSerial)return;searchMessage=error.message;}
    refreshView();
  });
  document.addEventListener("click",e=>{
    const el=e.target.closest("button"); if(page!=="markets" || !el)return;
    if(el.dataset.stockMarket) {
      leave();market=el.dataset.stockMarket;search="";matches=null;resultPage=0;candidateCount=6;byId("marketTerm").value="";refreshView();
    } else if(el.dataset.marketSymbol)openSymbol(el.dataset.marketSymbol);
    else if("marketClose" in el.dataset){stopDetail();refreshView();}
    else if("bookRefresh" in el.dataset && selected)void bookWatch?.refresh();
    else if(el.dataset.chartInterval && pager){hoverPoint=null;inspectBar(null);void pager.select(el.dataset.chartInterval);}
    else if(el.dataset.chartAction && pager){hoverPoint=null;inspectBar(null);void pager[el.dataset.chartAction]();}
    else if("marketClear" in el.dataset){++searchSerial;search="";matches=null;searchMessage="";resultPage=0;byId("marketTerm").value="";refreshView();}
    else if("marketStep" in el.dataset){resultPage=Math.max(0,resultPage+Number(el.dataset.marketStep));refreshView();}
    else if("marketMore" in el.dataset){candidateCount+=12;refreshView();}
  });
  document.addEventListener("visibilitychange",()=>{
    if(!selected||page!=="markets")return;
    bookWatch?.active(!document.hidden);pager?.active(!document.hidden);scheduleChart();
  });
  window.addEventListener("online",()=>{if(selected&&!document.hidden){void bookWatch?.refresh();if(pager&&!pager.state().loading)void pager.retry();}});
  function pointerIndex(point){
    const box=drawing.node.getBoundingClientRect();
    if(point.y<box.top || point.y>box.bottom || !box.width)return null;
    return drawing.plot.indexAt((point.x-box.left)*drawing.plot.width/box.width);
  }
  function inspectPointer(e){
    if(!drawing || !drawing.node.contains(e.target))return;
    const point={x:e.clientX,y:e.clientY};
    hoverPoint=e.pointerType==="touch"?null:point;
    inspectBar(pointerIndex(point));
  }
  document.addEventListener("pointermove",e=>{if(!drag && e.pointerType!=="touch")inspectPointer(e);});
  document.addEventListener("pointerout",e=>{
    if(!drag && drawing?.node.contains(e.target) && !drawing.node.contains(e.relatedTarget)){hoverPoint=null;inspectBar(null);}
  });
  document.addEventListener("focusout",e=>{if(e.target===drawing?.node){hoverPoint=null;inspectBar(null);}});
  document.addEventListener("pointerdown",e=>{
    const el=e.target.closest("#pricePlot");if(!el||!pager||e.button!==0)return;
    hoverPoint=null;drag={start:e.clientX,id:e.pointerId,market,symbol:selected};
    el.setPointerCapture(e.pointerId);
  });
  document.addEventListener("pointerup",e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag;drag=null;
    const plot=byId("pricePlot");
    if(!plot||!pager||d.market!==market||d.symbol!==selected)return;
    const box=plot.getBoundingClientRect(), shift=e.clientX-d.start;
    if(Math.abs(shift)>Math.max(36,box.width*.12)){
      inspectBar(null);
      if(shift>0)void pager.older();else void pager.newer();
    }else{
      inspectPointer(e);
    }
  });
  document.addEventListener("pointercancel",()=>{drag=null;inspectBar(null);});
  document.addEventListener("keydown",e=>{
    if(e.target.id!=="pricePlot"||!drawing||!["ArrowLeft","ArrowRight","Home","End","Escape"].includes(e.key))return;
    e.preventDefault();hoverPoint=null;const end=drawing.bars.length-1;
    inspectBar(e.key==="Escape"?null:e.key==="Home"?0:e.key==="End"?end:Math.max(0,Math.min(end,(selectedBar??end)+(e.key==="ArrowRight"?1:-1))));
  });
  function show(m,symbol){
    if(m!=="KR"&&m!=="US")return;
    if(m!==market){leave();market=m;search="";matches=null;resultPage=0;candidateCount=6;const term=byId("marketTerm");if(term)term.value="";}
    openSymbol(symbol);
  }
  return {draw,leave,reset,show};
})();
