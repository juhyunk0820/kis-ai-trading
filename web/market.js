"use strict";
const marketView = (() => {
  let market = "KR", selected = "", search = "", matches = null, resultPage = 0, candidateCount = 6;
  let detail = null, book = null, sources = null, searchMessage = "", detailMessage = "", serial = 0, searchSerial = 0;
  let pager=null, bookWatch=null, chartTimer, chartPhase, selectedBar=null, bookError="", drag=null;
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
    return '<h4>가격 차트</h4><div id="chartIntervals" class="controls chart-intervals" role="group" aria-label="봉 간격">'+
      Object.entries(stockChart.intervals).map(([id,label])=>'<button type="button" data-chart-interval="'+id+'">'+label+'</button>').join("")+
      '</div><div id="chartDrawing"></div><p id="chartPoint" class="chart-point"></p>'+
      '<div class="controls chart-nav"><button type="button" data-chart-action="older">← 이전 구간</button>'+
      '<button type="button" data-chart-action="newer">다음 구간 →</button><button type="button" data-chart-action="latest">최신 구간</button></div>'+
      '<p class="meta" id="chartNotice" role="status"></p>';
  }
  function showChart(){
    if(!pager || !byId("chartDrawing"))return;
    const st=pager.state(), bars=st.page?.bars??[], host=byId("chartDrawing");
    for(const el of byId("chartIntervals").children)el.setAttribute("aria-pressed",String(el.dataset.chartInterval===st.interval));
    for(const el of document.querySelectorAll("[data-chart-action]")){
      const action=el.dataset.chartAction;
      el.disabled=st.loading || (action==="older"&&!st.older) || (action==="newer"&&!st.newer);
    }
    const width=Math.max(80,Math.round((host.clientWidth || 600)-69)), height=width>=840?244:174;
    const chart=stockChart.plot(bars,width,height,selectedBar);
    const focus=document.activeElement?.id==="pricePlot";
    if(chart){
      const fixed=(at)=>stockChart.timeLabel(at,st.interval,market);
      const axes=chart.guides.map(g=>'<span>'+esc(g.label)+'</span>').join("");
      const middle=bars.length>3?'<span>'+esc(fixed(bars[Math.floor((bars.length-1)/2)].at))+'</span>':'';
      patch("chartDrawing",'<div class="chart-grid"><div id="pricePlot" role="img" tabindex="0" aria-label="'+
        esc(stockChart.intervals[st.interval]+'봉, '+bars.length+'개. 방향키로 가격 확인')+'">'+chart.svg+
        '</div><div class="chart-axis">'+axes+'</div></div><div class="market-scale chart-dates"><span>'+esc(fixed(bars[0].at))+'</span>'+
        middle+(bars.length>1?'<span>'+esc(fixed(bars.at(-1).at))+'</span>':'')+'</div>');
      if(focus && document.activeElement?.id!=="pricePlot")byId("pricePlot")?.focus({preventScroll:true});
      const bar=bars[chart.index], currency=market==="KR"?"KRW":"USD";
      byId("chartPoint").textContent=stockChart.timeLabel(bar.at,st.interval,market,true)+(stockChart.minutes[st.interval]?(market==="US"?" 뉴욕":" KST"):"")+
        (bar.open!=null?' · 시 '+fmt(bar.open)+' · 고 '+fmt(bar.high)+' · 저 '+fmt(bar.low):'')+' · 종 '+fmt(bar.close)+' '+currency+(bar.volume!=null?' · 거래량 '+fmt(bar.volume)+'주':'');
    }else{
      patch("chartDrawing",note(st.loading?"차트 조회 중":st.error?"차트 조회 대기":"이 구간의 관측 자료가 없습니다."));
      byId("chartPoint").textContent="";
    }
    byId("chartNotice").textContent=[st.loading?"조회 중":null,st.error,st.page?.source,st.page?.notice,
      chart?.hasCloses?"시가·고가·저가가 없는 구간은 종가선으로 표시합니다.":null].filter(Boolean).join(" · ");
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
        '<div id="marketBook"></div><div id="marketSources"></div></section>';
    }
    const q=s.quotes.find(q=>q.market===market && q.symbol===selected) || detail?.quote;
    byId("marketStockTitle").textContent=detail?.name || stocks(s).find(x=>x.symbol===selected)?.name || selected;
    patch("marketStockSummary", row(selected,detail?.exchange || marketName(market),q?fmt(q.price)+' '+(market==="KR"?"KRW":"USD"):"현재가 대기")+
      (q?note(q.quality+" · "+clock(q.sourceTime||q.asOf)):"")+(detailMessage?note(detailMessage):""));
    showChart();patch("marketBook",bookMarkup());patch("marketSources",sourcesMarkup());
    const phase=marketIsOpen();
    if(phase!==chartPhase){chartPhase=phase;if(phase && !document.hidden)void bookWatch?.refresh();scheduleChart();}
  }
  function draw(root,s) {
    if (!root.querySelector("#marketList")) {
      root.innerHTML='<div class="market-workspace"><div class="controls" id="marketTabs" role="group" aria-label="시장"></div>'+
        '<form id="marketSearch" class="market-search"><label for="marketTerm">종목명 또는 코드</label><div class="controls">'+
        '<input id="marketTerm" maxlength="80" placeholder="예: 삼성전자, AAPL"><button type="submit">검색</button>'+
        '<button type="button" data-market-clear>검색 해제</button></div></form><p class="meta" role="status" id="marketMessage"></p>'+
        '<div id="marketSelected"></div><div id="marketList"></div><div id="marketCandidates"></div><div id="marketNews"></div></div>';
      byId("marketTerm").value=search;
    }
    patch("marketTabs",["KR","US"].map(m=>'<button type="button" aria-pressed="'+(m===market)+'" data-stock-market="'+m+'">'+(m==="KR"?"국내":"해외 · 미국")+'</button>').join(""));
    byId("marketMessage").textContent=searchMessage;
    drawDetail(s);patch("marketList",listPanel(s));patch("marketCandidates",candidates(s));
    patch("marketNews",s.news?.length?'<details class="panel"><summary>세계 시장 자료</summary>'+s.news.slice(0,8).map(n=>
      '<div class="row"><div><strong>'+esc(n.title)+'</strong><small>'+esc(clock(n.asOf))+'</small></div>'+detailButton("news",n.id,"자료 열기")+'</div>').join("")+'</details>':"");
  }
  function refreshView() { if(page==="markets" && snapshot) draw(byId("data"),snapshot); }
  function stopDetail(){
    ++serial;clearTimeout(chartTimer);pager?.dispose();pager=null;bookWatch?.dispose();bookWatch=null;
    selected="";selectedBar=null;bookError="";chartPhase=undefined;detail=book=sources=null;detailMessage="";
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
    void request(path).then(r=>{if(id===serial)detail=r;}).catch(e=>{if(id===serial)detailMessage=e.message;}).finally(refreshView);
    void request(path+"/sources").then(r=>{if(id===serial)sources=r;}).catch(e=>{if(id===serial)sources={notice:e.message};}).finally(refreshView);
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
    else if(el.dataset.chartInterval && pager){selectedBar=null;void pager.select(el.dataset.chartInterval);}
    else if(el.dataset.chartAction && pager){selectedBar=null;void pager[el.dataset.chartAction]();}
    else if("marketClear" in el.dataset){++searchSerial;search="";matches=null;searchMessage="";resultPage=0;byId("marketTerm").value="";refreshView();}
    else if("marketStep" in el.dataset){resultPage=Math.max(0,resultPage+Number(el.dataset.marketStep));refreshView();}
    else if("marketMore" in el.dataset){candidateCount+=12;refreshView();}
  });
  document.addEventListener("visibilitychange",()=>{
    if(!selected||page!=="markets")return;
    bookWatch?.active(!document.hidden);scheduleChart();
  });
  window.addEventListener("online",()=>{if(selected&&!document.hidden){void bookWatch?.refresh();if(pager&&!pager.state().loading)void pager.retry();}});
  window.addEventListener("resize",()=>{if(selected && page==="markets")showChart();});
  document.addEventListener("pointerdown",e=>{
    const el=e.target.closest("#pricePlot");if(!el||!pager)return;
    drag={start:e.clientX,id:e.pointerId,market,symbol:selected};
    el.setPointerCapture(e.pointerId);
  });
  document.addEventListener("pointerup",e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag;drag=null;
    const plot=byId("pricePlot");
    if(!plot||!pager||d.market!==market||d.symbol!==selected)return;
    const box=plot.getBoundingClientRect(), shift=e.clientX-d.start;
    if(Math.abs(shift)>Math.max(36,box.width*.12)){
      selectedBar=null;
      if(shift>0)void pager.older();else void pager.newer();
    }else{
      const count=pager.state().page?.bars.length||0;
      selectedBar=Math.max(0,Math.min(count-1,Math.round((count-1)*(e.clientX-box.left)/box.width)));showChart();
    }
  });
  document.addEventListener("pointercancel",()=>{drag=null;});
  document.addEventListener("keydown",e=>{
    if(e.target.id!=="pricePlot"||!pager||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
    e.preventDefault();const end=(pager.state().page?.bars.length||1)-1;
    selectedBar=e.key==="Home"?0:e.key==="End"?end:Math.max(0,Math.min(end,(selectedBar??end)+(e.key==="ArrowRight"?1:-1)));showChart();
  });
  return {draw,leave,reset};
})();
