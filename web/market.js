"use strict";
const marketView = (() => {
  let market = "KR", selected = "", search = "", matches = null, resultPage = 0, candidateCount = 6;
  let detail = null, book = null, sources = null, health = null, searchMessage = "", detailMessage = "", serial = 0, searchSerial = 0;
  let chartView=null, chartStatus=null, bookWatch=null, chartPhase, bookError="";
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
  function quoteTimes(q) {
    return [q?.sourceTime&&"시세 기준 "+clock(q.sourceTime),q?.asOf&&"수신 "+clock(q.asOf)].filter(Boolean).join(" · ")||"시각 미확인";
  }
  function listPanel(s) {
    const rows = stocks(s), start = Math.min(resultPage, Math.max(0,Math.ceil(rows.length/12)-1))*12;
    const visible = rows.slice(start,start+12);
    const content = visible.length ? visible.map(x=>{
      const q=x.quote;
      const source=q?quoteTimes(q):"최근 시세 미수신";
      return '<button type="button" class="ds-stock" data-market-symbol="'+esc(x.symbol)+'" aria-pressed="'+(x.symbol===selected)+'">'+
        '<span>'+esc(x.name)+'<small>'+esc(x.symbol)+'</small></span><span>'+esc(q?fmt(q.price)+' '+q.currency:'—')+
        '<small>'+esc(q?.quality??'—')+'</small></span><small>'+esc(source)+'</small></button>';
    }).join("") : note(matches ? "일치하는 종목이 없습니다." : "보유·후보·시세 종목이 없습니다. 위에서 종목명 또는 코드를 검색하세요.");
    return panel(matches ? marketName(market)+" 종목 검색 결과" : marketName(market)+" 보유·후보·시세 종목",content+
      (rows.length>12 ? '<div class="controls market-pagination"><button type="button" data-market-step="-1"'+(start?'':' disabled')+
      '>이전</button><small>'+esc((start+1)+'–'+(start+visible.length)+' / '+rows.length)+'</small><button type="button" data-market-step="1"'+
      (start+12>=rows.length?' disabled':'')+'>다음</button></div>':""));
  }
  function candidates(s) {
    const list = s.candidates.filter(x=>x.market===market);
    return panel("장전 판단",list.length ? list.slice(0,candidateCount).map(c=>
      '<div class="row"><div>'+ticker(c.symbol,c.name||c.symbol)+'<small>'+(c.proposal?.status==="pending"?proposalBadge:classBadge(c.orderClass))+
        esc(sourcePrefix(c)+c.tradingDate+' · '+marketName(c.side)+' · '+c.reason)+'</small></div>'+
      detailButton("candidate",c.id,"판단 근거")+'</div>').join("")+
      (list.length>candidateCount?'<button type="button" data-market-more>이전 판단 더 보기</button>':'') : note("이 시장에 저장된 장전 판단이 없습니다."));
  }
  function chartShell() {
    return '<div class="chart-toolbar"><h4>가격 차트</h4><div id="chartIntervals" class="controls chart-intervals" role="group" aria-label="봉 간격">'+
      Object.entries(priceChart.intervals).map(([id,label])=>'<button type="button" data-chart-interval="'+id+'">'+label+'</button>').join("")+
      '</div><small class="chart-hint">끌어서 이동 · 휠로 확대/축소 · 방향키로 봉 보기</small></div>'+
      '<div id="priceChart" aria-label="가격 차트. 끌기·휠·방향키로 이동과 확대"></div><p class="meta" id="chartNotice" role="status"></p>';
  }
  function showChart(){
    const intervalsEl=byId("chartIntervals");
    if(!chartView || !intervalsEl)return;
    const st=chartStatus??{interval:chartView.interval()};
    for(const el of intervalsEl.children)el.setAttribute("aria-pressed",String(el.dataset.chartInterval===st.interval));
    const notice=byId("chartNotice"),text=[st.loading?"차트 조회 중":st.count===0&&!st.error&&!st.notice?"이 주기에 확인된 봉이 없습니다.":"",st.error,st.source,st.notice,
      st.hasCloses?"시가·고가·저가가 없는 구간은 종가선으로 표시합니다.":""].filter(Boolean).join(" · ");
    if(notice.dataset.text!==text){
      notice.dataset.text=text;
      // Lightweight Charts licence: attribution notice with a link to TradingView on the page that shows the chart.
      notice.replaceChildren(text?text+" · ":"",Object.assign(document.createElement("a"),{href:"https://www.tradingview.com/",target:"_blank",rel:"noopener noreferrer",
        textContent:"Charting by TradingView Lightweight Charts™"}));
    }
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
    return table+(book.notice?note(book.notice):"")+(bookError?note(bookError):"")+(book.asOf?note(stockChart.bookLabel(book)+" "+clock(book.asOf)+" · "+(market==="KR"?"원":"USD")+" / 주"):"");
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
  function sourcesMarkup(financial=false) {
    if (!sources) return note("공식 공시·재무자료 조회 중");
    const metrics=sources.metrics?.length ? dataRows(["항목","금액"],sources.metrics.map(x=>[esc(x.label),esc(x.value)]))+
      note((sources.period||"")+" 기준 · "+(sources.unit||"")):"";
    const news=(sources.news||[]).map(x=>({...x,date:x.date?.slice(0,10)}));
    if(!financial)return (news.length ? '<h4>관련 기사</h4>'+sourceLinks(news)+'<small>SBHNews · 기사 제목 원문 · '+
      external({title:"CC BY 4.0",url:"https://creativecommons.org/licenses/by/4.0/"})+'</small>' : "")+
      '<h4>최근 공시</h4>'+(sourceLinks(sources.filings)||note("확인된 회사별 공시 목록이 없습니다."))+
      (sources.notice?note(sources.notice):"")+sourceLinks(sources.links);
    return '<h4>재무제표</h4>'+metrics+sourceLinks(sources.statements)+(sources.source?note(sources.source):"")+
      (sources.notice?note(sources.notice):"")+sourceLinks(sources.links);
  }
  function drawDetail(s) {
    const root=byId("marketSelected");
    if(!selected){root.replaceChildren();root.dataset.symbol="";return;}
    if(root.dataset.symbol!==selected){
      root.dataset.symbol=selected;
      root.innerHTML='<section class="panel"><div class="panel-head"><h2 id="marketStockTitle"></h2><div class="controls"><span id="marketWatch"></span><button type="button" data-market-close>상세 닫기</button></div></div>'+
        '<div id="marketStockSummary"></div><div class="market-chart">'+chartShell()+'</div></section>'+
        '<section class="panel"><div class="panel-head"><h2>종목 정보</h2><div class="controls" role="group" aria-label="종목 정보">'+
        '<button data-stock-tab="marketDepth" aria-pressed="true">호가</button><button data-stock-tab="marketSources" aria-pressed="false">뉴스·공시</button>'+
        '<button data-stock-tab="marketFinancial" aria-pressed="false">재무제표</button></div></div>'+
        '<div id="marketDepth" class="market-orderbook"><div class="panel-head"><h4>호가</h4><button type="button" data-book-refresh>호가 새로고침</button></div>'+
        '<div id="marketBook"></div></div><div id="marketSources" hidden></div><div id="marketFinancial" hidden><div id="marketStatements"></div><div id="marketHealth"></div></div></section>';
      mountChart();
    }
    const current=s.quotes.find(q=>q.market===market && q.symbol===selected && q.currency!=="POINT");
    const q=!current || Date.parse(detail?.quote?.asOf)>Date.parse(current.asOf) ? detail?.quote : current;
    byId("marketStockTitle").textContent=detail?.name || stocks(s).find(x=>x.symbol===selected)?.name || selected;
    patch("marketStockSummary", row(selected,detail?.exchange || marketName(market),q?fmt(q.price)+' '+(market==="KR"?"KRW":"USD"):"현재가 대기")+
      (q?note(q.quality+" · "+quoteTimes(q)):"")+(detailMessage?note(detailMessage):""));
    patch("marketWatch",watchButton()+(typeof ontologyView==="undefined"?"":ontologyView.stock(s,market,selected)));
    showChart();patch("marketBook",bookMarkup());patch("marketHealth",healthMarkup());patch("marketSources",sourcesMarkup());
    patch("marketStatements",sourcesMarkup(true));
    const phase=marketIsOpen();
    if(phase!==chartPhase){chartPhase=phase;if(phase && !document.hidden)void bookWatch?.refresh();}
  }
  // ☆ 관심종목 (owner only): adds or removes the open symbol from the watchlist.
  function watchButton(){
    if(snapshot?.canManageStrategy!==true||typeof watchlistView==="undefined")return "";
    const on=watchlistView.has(market,selected);
    return on==null?"":'<button type="button" data-watch-toggle aria-pressed="'+on+'">'+(on?"★ 관심종목":"☆ 관심종목")+"</button>";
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
    const overview=byId("marketOverview");
    overview.hidden=matches!==null||!!searchMessage;
    if(!overview.hidden){loadOverview();patch("marketOverview",overviewView.markup(overviews[market]));overviewView.paint(overview);}
    drawDetail(s);patch("marketList",listPanel(s));patch("marketCandidates",candidates(s));
    patch("marketNews",s.news?.length?'<details class="panel"><summary>세계 시장 자료</summary>'+s.news.slice(0,8).map(n=>
      '<div class="row"><div><strong>'+esc(n.title)+'</strong><small>'+esc(clock(n.asOf))+'</small></div>'+detailButton("news",n.id,"자료 열기")+'</div>').join("")+'</details>':"");
  }
  // The server caches the overview for 10 minutes; ask again after 5 so a fresh one appears soon after.
  function loadOverview(){
    const m=market,cur=overviews[m];
    if(cur?.loading||(cur&&Date.now()-cur.at<300000))return;
    const pending=overviews[m]={...cur,loading:true,at:cur?.at??0};
    void Promise.all([request("/api/market-overview/"+m),request("/api/market-temperature?market="+m).catch(()=>null)])
      .then(([data,temp])=>({data,temp}),error=>({...cur,error:error.message}))
      .then(result=>{
        if(overviews[m]!==pending)return;
        overviews[m]={...result,at:Date.now()};
        if(m===market)refreshView();
      });
  }
  function refreshView() { if(page==="markets" && snapshot) draw(byId("data"),snapshot); }
  function stopDetail(){
    ++serial;chartView?.dispose();chartView=null;chartStatus=null;bookWatch?.dispose();bookWatch=null;
    // The detail markup is rebuilt (and the chart mounted again) on the next draw, even for the same symbol.
    const root=byId("marketSelected");if(root){root.replaceChildren();root.dataset.symbol="";}
    selected="";bookError="";chartPhase=undefined;detail=book=sources=health=null;detailMessage="";
  }
  function leave(){stopDetail();++searchSerial;searchMessage="";}
  function reset(){
    leave();market="KR";matches=null;search="";resultPage=0;candidateCount=6;
    delete overviews.KR;delete overviews.US;
    byId("data")?.querySelector(".market-workspace")?.remove();
  }
  function mountChart(){
    const host=byId("priceChart");
    if(!host||!selected)return;
    const path="/api/market/"+market+"/"+encodeURIComponent(selected);
    const id=serial;
    chartView?.dispose();
    try{
      chartView=priceChart.create(host,{market,symbol:selected,interval:"1d",isOpen:marketIsOpen,
        load:(interval,before)=>request(path+"/chart?interval="+interval+(before?"&before="+encodeURIComponent(before):"")),
        onStatus:st=>{if(id===serial){chartStatus=st;showChart();}}});
      chartView.active(!document.hidden);
    }catch(e){chartView=null;host.replaceChildren();host.append(Object.assign(document.createElement("p"),{className:"meta",textContent:e.message}));}
  }
  function openSymbol(symbol) {
    if(page!=="markets"||!snapshot||!symbol)return;
    stopDetail();
    const id=serial,path="/api/market/"+market+"/"+encodeURIComponent(symbol);
    selected=symbol;
    unified.instrument(market,symbol);
    refreshView();
    byId("marketSelected")?.scrollIntoView({block:"nearest"});
    bookWatch=stockChart.watchBook(()=>request(path+"/book"),(value,error)=>{
      if(id===serial){book=value;bookError=error;patch("marketBook",bookMarkup());}
    },marketIsOpen);
    bookWatch.active(!document.hidden);
    async function load(suffix,apply){
      let result;
      try{result=await request(path+suffix);}
      catch(e){result={notice:e.message};}
      if(id!==serial||page!=="markets"||!snapshot)return;
      apply(result);
      drawDetail(snapshot);
    }
    void load("?history=0",r=>{
      if(r.market!==market||r.symbol!==symbol){detailMessage=r.notice||"선택한 종목의 시세를 확인하지 못했습니다.";return;}
      detail=r;
    });
    void load("/sources",r=>{sources=r;});
    void load("/health",r=>{health=r;});
  }
  document.addEventListener("input",e=>{
    if(page!=="markets"||e.target.id!=="marketTerm")return;
    search=e.target.value;
    ++searchSerial;
    if(matches||searchMessage){matches=null;searchMessage="";resultPage=0;refreshView();}
  });
  document.addEventListener("submit",async e=>{
    if(page!=="markets"||!snapshot||e.target.id!=="marketSearch")return;
    e.preventDefault(); const id=++searchSerial; const query=search.trim();
    if(!query) { matches=null;searchMessage="";resultPage=0;refreshView();return; }
    if(selected){stopDetail();unified.instrument(market,null);}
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
    if(el.dataset.stockTab) {
      for (const button of byId("marketSelected").querySelectorAll("[data-stock-tab]")) {
        button.setAttribute("aria-pressed", String(button===el));
        byId(button.dataset.stockTab).hidden=button!==el;
      }
    } else if(el.dataset.stockMarket) {
      if(market===el.dataset.stockMarket)return;
      leave();market=el.dataset.stockMarket;search="";matches=null;resultPage=0;candidateCount=6;byId("marketTerm").value="";
      unified.instrument(market,null);refreshView();
    } else if(el.dataset.marketSymbol)openSymbol(el.dataset.marketSymbol);
    else if("marketClose" in el.dataset){stopDetail();unified.instrument(market,null);refreshView();}
    else if("watchToggle" in el.dataset && selected){
      const id=serial;
      el.disabled=true;
      void watchlistView.toggle(market,selected)
        .then(on=>on?"관심종목에 담았습니다. 알림은 관심종목 화면에서 겁니다.":"관심종목에서 뺐습니다.",e=>e.message)
        .then(message=>{if(id===serial){el.disabled=false;detailMessage=message;refreshView();}});
    }
    else if("bookRefresh" in el.dataset && selected)void bookWatch?.refresh();
    else if(el.dataset.chartInterval && chartView){void chartView.select(el.dataset.chartInterval);}
    else if("marketClear" in el.dataset){++searchSerial;search="";matches=null;searchMessage="";resultPage=0;byId("marketTerm").value="";refreshView();}
    else if("marketStep" in el.dataset){resultPage=Math.max(0,resultPage+Number(el.dataset.marketStep));refreshView();}
    else if("marketMore" in el.dataset){candidateCount+=12;refreshView();}
  });
  document.addEventListener("visibilitychange",()=>{
    if(!selected||page!=="markets")return;
    bookWatch?.active(!document.hidden);chartView?.active(!document.hidden);
  });
  window.addEventListener("online",()=>{if(selected&&!document.hidden){void bookWatch?.refresh();void chartView?.refresh();}});
  function show(m,symbol){
    if(page!=="markets"||!snapshot||(m!=="KR"&&m!=="US"))return;
    if(m!==market){leave();market=m;search="";matches=null;resultPage=0;candidateCount=6;const term=byId("marketTerm");if(term)term.value="";}
    if(symbol)openSymbol(symbol);
    else {stopDetail();unified.instrument(market,null);refreshView();}
  }
  /** The symbol on screen, for the AX panel's context ("이거 사줘"). */
  const focus=()=>selected?{market,symbol:selected,name:(snapshot?.quotes||[]).find(q=>q.market===market&&q.symbol===selected)?.name||detail?.quote?.name||selected}:null;
  return {draw,leave,reset,show,focus,refresh:refreshView};
})();
