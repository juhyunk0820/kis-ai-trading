/* Shared data lives in desk-core/desk-model, not in the DOM. All trade controls
   delegate to the existing confirmed, version-checked application actions. */
const unified = (() => {
 const paths={
desk:'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
market:'M5 3v5m0 7v6M2.5 8h5v7h-5zM13 2v4m0 7v5m-2.5-12h5v7h-5zM20 8v4m0 6v4m-2.5-10h5v6h-5z',
star:'M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3zM5 2v5M2.5 4.5h5',
order:'M4 7h16l-4-4m4 14H4l4 4M20 7l-4 4M4 17l4-4',
pie:'M10 3a9 9 0 1 0 11 11H10z M14 2v8h8a9 9 0 0 0-8-8Z',
chat:'M21 13a5 5 0 0 1-5 5h-6l-6 4v-6a6 6 0 0 1-2-4V8a5 5 0 0 1 5-5h9a5 5 0 0 1 5 5z M7 9h10M7 13h6',
slider:'M3 6h6M13 6h8M3 17h10M17 17h4M9 4h4v4H9zM13 15h4v4h-4z',
gear:'M10 2h4l.6 2.7 2.3 1.2 2.7-.6 2 3.4-1.9 2v2.6l1.9 2-2 3.4-2.7-.6-2.3 1.2L14 22h-4l-.6-2.7-2.3-1.2-2.7.6-2-3.4 1.9-2v-2.6l-1.9-2 2-3.4 2.7.6 2.3-1.2z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
bell:'M5 16v-6a7 7 0 1 1 14 0v6l2 2H3z M10 21h4',
check:'M4 12l5 5L20 6',arrow:'M4 12h16m-6-6 6 6-6 6',r:'M9 5l7 7-7 7',back:'M20 12H4l6-6m-6 6 6 6',
alert:'M12 3L2 20h20z M12 9v4m0 3v.5',stop:'M8 2h8l6 6v8l-6 6H8l-6-6V8zM9 9h6v6H9z',
pause:'M8 5v14M16 5v14',calendar:'M3 5h18v16H3zM3 10h18M7 3v4M17 3v4',close:'M5 5l14 14M19 5 5 19',menu:'M3 6h18M3 12h18M3 18h18',
play:'M6 4l14 8-14 8z',history:'M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2',
help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2.2c-1 .8-2 1-2 2.8m0 3v.2',
next:'M5 5l10 7-10 7zM19 4v16',up:'M4 18l6-6 4 3 7-9M15 6h6v6',screen:'M3 4h18v13H3zM12 17v4M8 21h8',
pen:'M4 16L17 3l4 4-13 13-5 1zM14 6l4 4',refresh:'M20 9a8.5 8.5 0 1 0 0 6M20 3v6h-6'}

 const icons=['desk','market','star','order','pie','chat','slider','gear'];
 const icon=i=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[i]+'"/></svg>';
 const b=(key,content,cls="")=>'<button type="button" class="'+cls+'" data-desk="'+esc(key)+'">'+content+'</button>';
 const put=(id,html)=>{
   const host=byId(id); host.hidden=!html;
   if(host.innerHTML===html)return;
   const active=host.contains(document.activeElement)?document.activeElement.dataset.desk:null;
   host.innerHTML=html;
   if(active) Array.from(host.querySelectorAll('button')).find(x=>x.dataset.desk===active)?.focus({preventScroll:true});
 };
 const kv=(k,v)=>'<div class="ds-kv"><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>';
 const amount=n=>n==null?'미확인':fmt(n)+'주';
 let lastAt, disconnected=false, cache=null, serial=0, step='', rows=[], checks=[], filter='', expanded=false, selected='', limit=12;
 function reset(){
   serial++; cache=null; lastAt=null; disconnected=false; listY=0; trend=null;
   step=filter=selected=''; rows=[]; checks=[]; expanded=false; limit=12;
   for(const id of ['deskMain','deskScope','deskTabs','deskStatus','deskFlow','deskRecent','deskHoldings'])put(id,'');
 }
 function menu(){
   const owner=snapshot?.canManageStrategy;
   let tabs='';
   byId('menu').innerHTML=menuGroups.map(([name,keys],idx)=>{
     const allowed=keys.filter(k=>!ownerPages.has(k)||owner);
     if(!allowed.length)return '';
     const here=allowed.includes(destination);
     // AX uses its own tabs so pinned conversations, graph drafts and reports share the same room.
     if(here&&allowed.length>1&&page!=='ax')tabs=allowed.map(k=>'<button data-page="'+k+'"'+(k===destination?' aria-current="page"':'')+'>'+esc(titles[k])+'</button>').join('');
     return '<button data-page="'+allowed[0]+'" aria-label="'+name+'" title="'+name+'"'+(here?' aria-current="page"':'')+'>'+icon(icons[idx])+'<span>'+name+'</span></button>';
   }).join('');
   put('deskTabs',tabs);
 }
 function status(s){
   const a=s.automation, owner=s.canManageStrategy===true;
   put('deskStatus','<span class="ds-env">'+esc(modes[s.mode])+'</span><strong class="'+(disconnected||s.halted?'ds-warn':'ds-mint')+'">'+
     esc(disconnected?'연결 확인 중':a?.permission||'주문 상태 확인 중')+'</strong>'+
     '<small>'+esc(disconnected?'마지막 수신 '+clock(lastAt):a?.heartbeat)+'</small>'+
     (owner&&!s.halted?(s.running?detailButton('control','pause','일시 정지'):'')+detailButton('control','halt','비상 정지'):go('account','운영·계좌')));
 }
 function jump(to){
   if(page!==to){
     deskHistory.push({page,focus:deskFocus,filter,step,selected,limit,expanded,y:scrollY,stock:page==='markets'?marketView.focus():null});
     if(deskHistory.length>12)deskHistory.shift();
   }
   navigate(to);
   if(to==='markets'&&deskFocus?.symbol)marketView.show(deskFocus.market,deskFocus.symbol);
   window.scrollTo(0,0);
 }
 function restore(){
   const h=deskHistory.pop();
   if(!h)return;
   if(h.focus)setDeskFocus(h.focus);
   else deskFocus=null;
   filter=h.filter;step=h.step;selected=h.selected;limit=h.limit;
   navigate(h.page);
   if(h.stock&&h.page==='markets')marketView.show(h.stock.market,h.stock.symbol);
   expanded=h.expanded;
   draw(snapshot);
   window.scrollTo(0,h.y);
 }
 function instrument(market,symbol){
   if(!snapshot||page!=='markets')return;
   const m=snapshot.automation?.markets.find(x=>x.market===market);
   if(!m)return;
   if(!symbol||deskFocus?.market!==market||deskFocus.symbol!==symbol){
     setDeskFocus({market,day:m.day,symbol});
     selected='';
   }
   draw(snapshot);
 }
 function inquiryButtons(){
   return b('ax','AX에 질문')+(snapshot?.canManageStrategy&&snapshot.mode!=='live'?b('preview','보고서 미리보기'):'');
 }
 function analysis(s){
   const f=deskFocus;
   if(!f?.symbol||!f.day)return '';
   const positions=s.holdings.filter(x=>x.market===f.market&&x.symbol===f.symbol);
   const candidates=deskCore.deskRows(s,f.market,f.day,readPlan(s,f)).filter(x=>x.symbol===f.symbol);
   const r=candidates.find(matches);
   if(r?.decisionRef&&!f.decisionRef)setDeskFocus({...r,asOf:f.asOf});
   const h=r?.balance??(positions.length===1?positions[0]:null);
   const links=(s.canManageStrategy&&s.mode!=='live'?b('proof',deskFocus.decisionRef?'판단 근거와 성과':'해당일 판단 목록'):'')+
     (r?.orderId?b('order','주문·체결 보기'):'')+b('performance','종목 성과')+b('assets','보유 자산')+inquiryButtons();
   return '<section class="panel ds-analysis"><div><h2>종목 분석 · '+esc(f.name||h?.name||f.symbol)+'</h2>'+
     (r?'<p>'+esc(r.origin+' · '+r.status+(r.orderId?' · 체결 '+amount(r.filled)+' / '+amount(r.quantity):''))+'</p>':
       note(candidates.length?'같은 종목의 기록 '+candidates.length+'건 · 개별 판단을 선택하세요.':'선택한 거래일에 연결된 주문 기록이 없습니다.'))+
     note(h?'최근 잔고 '+amount(h.quantity)+' · 주문별 반영과 별도':'최근 잔고에 해당 종목 없음')+'</div>'+
     '<div class="ds-links">'+links+'</div></section>';
 }
 function orderPage(s){
   const f=deskFocus;
   if(!f?.symbol||!f.day)return '';
   const positions=s.holdings.filter(h=>h.market===f.market&&h.symbol===f.symbol);
   const view=deskCore.deskRows(s,f.market,f.day,readPlan(s,f));
   const r=view.find(matches);
   if(r?.decisionRef&&!f.decisionRef)setDeskFocus({...r,asOf:f.asOf});
   const holdings=r?.balance??(positions.length===1?positions[0]:null);
   const at=v=>v?clock(v):'시각 미확인';
   const hdr='<div class="panel-head"><h2>'+esc(f.name||f.symbol)+' · '+esc(f.symbol)+'</h2><small>'+esc(marketName(f.market)+' · '+f.day)+'</small></div>';
   const holding=kv('잔고 조회 시점',at(r?.balance?r.balance.asOf:s.asOf))+kv('최근 보유 수량',holdings?amount(holdings.quantity):'미확인')+
     kv('원화 평가액',holdings?.valueKrw==null?'미확인':krw(holdings.valueKrw));
   const links='<div class="ds-links">'+b('market','종목 분석')+b('performance','종목 성과')+(page==='journal'?b('assets','보유 자산'):r?.orderId?b('order','주문·체결 보기'):'')+
     (r?.orderId?detailButton('order',r.orderId,'주문 원본·경위'):'')+
     (r?.decisionRef?b('proof','판단 근거'):'')+inquiryButtons()+'</div>';
   const title=page==='journal'?'전체 주문 기록':'계좌 전체';
   const missing=f.orderId?'선택한 주문이 최근 조회 범위를 벗어났습니다.':'연결된 주문을 확인할 수 없습니다.';
   const journal=r?.orderId?(s.journal||[]).filter(j=>j.orderId===r.orderId):[];
   const trace=r?.orderId?'<strong class="ds-'+r.tone+'">'+esc(r.origin+' · '+marketName(r.side)+' · '+r.status)+'</strong>'+
     note('주문 '+r.orderId+' · 최종 변경 '+at(r.updatedAt))+'<div class="ds-amounts">'+quantities(r)+'</div>'+
     kv("지정가",Number.isFinite(r.price)?fmt(r.price)+(r.market==="US"?" USD":"원"):"미확인")+
     '<ol class="ds-timeline">'+[r.origin,r.receipt?"증권사 접수":r.receipt===false?"접수 전":"접수 미확인",r.status].map(t=>'<li>'+esc(t)+'</li>').join("")+'</ol>':note(missing);
   return '<section class="panel ds-ledger">'+hdr+'<div class="ds-pair"><div>'+trace+'</div>'+
     '<div>'+holding+note(r?.balance?r.balance.status+' · '+r.balance.detail:'최근 잔고만으로 개별 주문의 반영 여부를 확정할 수 없습니다.')+'</div></div>'+
     (page==='journal'&&journal.length?'<details><summary>해당 주문의 기록 '+journal.length+'건</summary>'+
       journal.map(j=>row(j.event,j.detail,at(j.asOf))).join('')+'</details>':'')+
     links+'</section><h2 class="ds-divider">'+title+'</h2>';
 }
 function orderSelect(o){
   if(!o?.tradingDate||!o.market)return detailButton("order",o.id,"주문 열기");
   return b('record:'+o.id,deskFocus?.orderId===o.id?'선택 중':'흐름 보기')+' '+detailButton("order",o.id,"주문 열기");
 }
 function chooseOrder(id){
   const s=snapshot,o=s.orders.find(x=>x.id===id);
   if(!o)return;
   const entries=cache?.key===o.market+'/'+o.tradingDate?cache.entries:[];
   const r=deskCore.deskRows(s,o.market,o.tradingDate,entries).find(x=>x.orderId===id);
   if(!r)return details('order',id);
   if(page!=='journal')jump('journal');
   // A journal selection replaces the current desk row, not the visit saved by jump().
   selected=r.key;
   if(filter&&filter!==r.origin)filter='';
   setDeskFocus(r);
   drawData();
   window.scrollTo(0,0);
 }
 function scope(s){
   if(['portfolio','compare','profitCalendar'].includes(page) && deskHistory.length){
     const label=esc(titles[deskHistory.at(-1).page]+' 돌아가기');
     return '<button type="button" class="ds-return" data-desk="back" aria-label="'+label+'" title="'+label+'">'+icon('back')+'</button>';
   }
   if(!deskFocus?.day||page==='home'||page==='checks'||page==='notices')return '';
   const prior=deskHistory.at(-1);
   const dest=prior?esc(titles[prior.page]+' 돌아가기'):'';
   return (prior?'<button type="button" class="ds-return" data-desk="back" aria-label="'+dest+'" title="'+dest+'">'+icon('back')+'</button>':'')+
     '<strong>'+esc(marketName(deskFocus.market)+' · '+deskFocus.day)+'</strong>'+
     esc([deskFocus.symbol,deskFocus.origin].filter(Boolean).join(' · '))+b('clear','선택 해제');
 }
 function readPlan(s,m) {
   if(!s.canManageStrategy||s.mode==='live')return [];
   const key=m.market+'/'+m.day;
   if(cache?.key===key && (cache.pending||Date.now()-cache.at<30000))return cache.entries;
   const token=++serial;
   cache={key,pending:true,entries:cache?.key===key?cache.entries:[],at:Date.now()};
   request('/api/semantic/decisions?'+new URLSearchParams({market:m.market,day:m.day})).then(d=>{
     if(token!==serial)return;
     if(d.mode!==s.mode||d.market!==m.market||d.day!==m.day||!Array.isArray(d.entries))throw Error();
     cache.entries=d.entries; cache.missing=d.capture!=='present';
   }).catch(()=>{
     if(token===serial){cache.entries=[];cache.failed=true;}
   }).finally(()=>{
     if(token!==serial)return;
     cache.pending=false;cache.at=Date.now();
     if(snapshot&&['home','markets','journal','assets','portfolio'].includes(page))draw(snapshot);
   });
   return cache.entries;
 }
 function monitor(m,tabs,order) {
   const p=m.progress;
   const top='<div class="panel-head"><h2>장전 AI 자동매매</h2><div class="ds-tabs">'+tabs+'</div></div>'+
     '<div class="ds-date"><strong>'+esc(m.phase)+'</strong><span>'+esc(m.day)+' '+(m.market==='US'?'ET':'KST')+' · AX 지시 제외</span></div>';
   if(!p)return '<section class="panel ds-flow">'+top+legacyAutomationSummary(m)+'</section>';
   const steps=p.steps, current=steps.find(x=>x.key===step)||steps.find(x=>['attention','running','held'].includes(x.tone))||steps.at(-1);
   const fill=order?.filled;
   const progress=order?'<button type="button" class="ds-fill" data-desk="record:'+esc(order.orderId)+'"><span><strong>'+esc(order.name||order.symbol)+'</strong><small>'+esc(order.status)+'</small></span>'+
     '<b>'+esc(amount(order.quantity)+' 중 '+amount(fill)+' 체결')+'</b>'+
     (Number.isFinite(fill)&&order.quantity>0?'<progress aria-label="체결 비율" max="'+esc(order.quantity)+'" value="'+esc(fill)+'"></progress>':'')+
     '<span><small>'+esc(order.orderId)+'</small>주문 상세 ›</span></button>':'';
   return '<section class="panel ds-flow">'+top+
     '<div class="ds-steps">'+steps.map((x,i)=>b('step:'+x.key,'<i>'+(x.tone==='done'?icon('check'):i+1)+'</i><span>'+esc(x.label)+'</span><b>'+esc(x.status)+'</b>',x.tone+(current===x?' chosen':''))).join('')+'</div>'+
     (current?'<div class="ds-desc"><b>'+esc(current.label)+'</b> '+esc(current.detail||current.status)+' <small>'+esc(current.at?clock(current.at):'')+'</small>'+
       (snapshot.canManageStrategy&&snapshot.mode!=='live'&&['selection','model'].includes(current.key)?b('day','거래일 판단 목록'):'')+
       (snapshot.canManageStrategy&&current.key==='selection'?b('settings','선정 기준'):'')+
       (current.key==='power'&&m.market==='US'&&snapshot.automation.usBuyingPower?b('power','구매력 내역'):'')+
       (['order','fill'].includes(current.key)?b('timeline','주문·체결 보기'):'')+
       '</div>':'')+
     progress+'<details id="dsSchedule"'+(byId('dsSchedule')?.open?' open':'')+'><summary>'+esc(p.headline)+' · 일정 및 전체 단계</summary>'+note(m.schedule)+automationTimeline(p)+'</details></section>';
 }
 function quote(s,r){
   const currency=r.market==='KR'?'KRW':'USD';
   return s.quotes?.find(q=>q.market===r.market&&q.symbol===r.symbol&&q.currency===currency);
 }
 function rowView(s,r){
   const q=quote(s,r),decision=r.side?marketName(r.side)+' '+amount(r.proposed??r.quantity):r.status;
   return b('row:'+r.key,'<span><b>'+esc(r.name||r.symbol)+'</b><small>'+esc(r.symbol)+'</small></span>'+
     '<span>'+esc(q?.price!=null?fmt(q.price)+' '+q.currency:'—')+'</span><span>'+esc(decision)+'<small>'+esc(r.origin)+'</small></span>'+
     '<span class="ds-'+r.tone+'">'+esc(r.status)+'</span>', 'ds-line'+(selected===r.key?' selected':''));
 }
 function quantities(r){
   return kv('제안',amount(r.proposed))+kv('서버 허용',amount(r.allowed))+
     kv('접수',r.receipt?amount(r.quantity):r.orderId?'확인 필요':'접수 근거 없음')+
     kv('누적 체결',r.orderId?amount(r.filled):'해당 없음');
 }
 let trend;
 function spark(r,q){
   const key=[r.market,r.day,r.symbol].join('/');
   if(trend?.key!==key)trend={key,points:[]};
   const time=Date.parse(q.sourceTime||q.asOf), p=trend.points;
   if(Number.isFinite(q.price)&&time>(p.at(-1)?.time??0))p.push({time,price:q.price});
   if(p.length>60)p.shift();
   if(p.length<2)return '';
   const prices=p.map(x=>x.price),max=Math.max(...prices),min=Math.min(...prices);
   const points=prices.map((v,i)=>(i*250/(p.length-1))+','+(max===min?28:53-(v-min)*50/(max-min))).join(' ');
   return '<svg class="ds-spark" viewBox="0 0 250 56" role="img" aria-label="선택 이후 수신 가격 추이"><polyline points="'+points+'" stroke="currentColor" stroke-width="2" fill="none"/></svg>'+note('선택 후 수신 '+p.length+'건 · 관측 순서');
 }
 function detail(s,r){
   if(!r)return '<div class="panel">'+note('확인할 종목을 목록에서 선택하세요.')+'</div>';
   const q=quote(s,r);
   return '<section class="panel ds-detail">'+b('list','‹ 목록으로','ds-narrow')+
     '<div class="panel-head"><h2>'+esc(r.name||r.symbol)+'</h2><small>'+esc(r.symbol)+'</small></div>'+
     (q?'<div class="ds-price">'+esc(fmt(q.price)+' '+q.currency)+'</div>'+note('최근 시세 · '+clock(q.sourceTime||q.asOf))+spark(r,q):'')+
     '<p class="ds-'+r.tone+'">'+esc(r.origin+' · '+r.status)+'</p>'+quantities(r)+note(r.reason||'저장된 사유가 없습니다.')+
     '<div class="ds-links">'+(r.symbol?b('market','종목 분석'):'')+(r.orderId?b('order','주문·체결 보기'):'')+
     (r.decisionRef?b('proof','판단 근거'):'')+inquiryButtons()+'</div></section>';
 }
 function checkList(all){
   const items=all?checks:checks.slice(0,1);
   if(!items.length)return all?note('현재 확인한 범위에 점검 항목이 없습니다.'):'';
   const targets={market:'시장 탐색',account:'운영·계좌',order:'주문·체결',evaluation:'AI 판단',aiops:'AI 운영'};
   return '<div class="ds-alerts'+(all?' ds-checks':'')+'">'+items.map((x,i)=>b('check:'+i,icon('alert')+'<span><b>'+esc(x.title)+'</b> '+
     esc(x.detail)+(all?'<small>'+esc(x.at?clock(x.at):'관측 시각 미확인')+'</small>':'')+'</span>'+
     (all?'<strong>'+targets[x.action]+'</strong>':'')+icon('r'))).join('')+
     (all?'':b('checks','점검 전체 '+checks.length+'건'))+'</div>';
 }
 function operations(s){
   const a=s.automation;
   return '<div class="ds-stats">'+[
     ['주문 제어',a?.permission||'확인 대기'],['서버 작업',a?.heartbeat||'기록 대기'],
     ['최근 잔고',s.asOf?clock(s.asOf):'확인 대기'],['점검 항목',checks.length+'건']
   ].map(([k,v])=>kv(k,v)).join('')+'</div>'+
     panel('지금 확인할 일',checkList(true)+note('미확정 주문, 계좌 및 서버 상태, 시장별 진행, 보고서 순으로 확인합니다. 접수 상태만으로 재주문하지 마세요.'))+
     '<div class="ds-pair">'+(a?.markets||[]).map(m=>panel(marketName(m.market)+' · '+m.day,
       note(m.phase+' · '+(m.progress?.headline||m.decision||'기록 대기'))+note(m.schedule)+
       b('session:'+m.market,'데스크에서 확인'))).join('')+'</div>'+
     (a?.usBuyingPower?buyingPowerPanel(a.usBuyingPower):'');
 }
 function home(s) {
   const sessions=s.automation?.markets||[];
   const m=sessions.find(x=>x.market===deskFocus?.market)||sessions.find(x=>/정규장|거래 중|장전/.test(x.phase))||sessions[0];
   if(!m){put('deskFlow',note('시장별 운용 기록을 기다리고 있습니다.'));return '';}
   if(!deskFocus||deskFocus.market!==m.market||deskFocus.day!==m.day){
     setDeskFocus({market:m.market,day:m.day});selected=filter=step='';limit=12;expanded=false;
   }
   const entries=readPlan(s,m);
   rows=deskCore.deskRows(s,m.market,m.day,entries);
   if(filter&&!rows.some(r=>r.origin===filter))filter='';
   const visible=rows.filter(r=>!filter||r.origin===filter);
   const r=visible.find(matches)||visible.find(x=>x.key===selected)||visible[0];
   if(r)limit=Math.max(limit,visible.indexOf(r)+1);
   selected=r?.key||'';
   setDeskFocus(r||{market:m.market,day:m.day});
   const tabs=sessions.map(x=>b('session:'+x.market,marketName(x.market),m===x?'selected':'')).join('');
   const warning=cache?.failed?'당시 판단 조회 실패 · 주문과 후보 기록만 표시합니다.':cache?.missing?'장전 판단 원본 미확인 · 주문과 후보 기록을 구분해 표시합니다.':'';
   const filters=['',...new Set(rows.map(x=>x.origin))].map(x=>b('filter:'+x,esc(x||'전체'),filter===x?'selected':'')).join('');
   const automated=rows.find(x=>x.orderId && x.origin==='장전 AI');
   put('deskFlow',monitor(m,tabs,automated));
   const main='<div class="ds-main">'+(s.canManageStrategy?checkList(false):'')+
     '<section class="panel ds-table"><div class="panel-head"><h2>종목별 운용 현황 · '+visible.length+'</h2><div class="ds-tabs">'+filters+'</div></div>'+
     (warning?note(warning):'')+
     (visible.length?'<div class="ds-line ds-caption"><span>종목</span><span>최근 시세</span><span>판단 · 출처</span><span>상태</span></div>'+
       visible.slice(0,limit).map(x=>rowView(s,x)).join('')+(visible.length>limit?b('more','더 보기'):''):note(cache?.pending?'판단 자료 조회 중':'이 범위에 확인된 기록이 없습니다.'))+
     note('최근 주문 200건과 후보 100건 범위 · '+m.day+' 현지 거래일')+'</section></div>';
   return '<div class="ds-layout'+(expanded?' expanded':'')+'">'+main+detail(s,r)+'</div>';
 }
 function matches(r){
   const f=deskFocus;
   return f?.market===r.market&&f.day===r.day&&(
     f.orderId?r.orderId===f.orderId:f.decisionRef?r.decisionRef===f.decisionRef:f.candidateId?r.candidateId===f.candidateId:false);
 }
 function draw(s){
   status(s);
   checks=s.canManageStrategy?deskCore.checkItems(s):[];
   put('deskScope',scope(s));
   put('deskMain',page==='home'?home(s):page==='checks'?operations(s):
     page==='markets'?analysis(s):['journal','assets'].includes(page)?orderPage(s):'');
 }
 function click(action){
   if(!snapshot)return;
   const arg=action.slice(action.indexOf(':')+1), key=action.split(':')[0];
   const r=deskFocus;
   if(key==='session'){
     const m=snapshot.automation.markets.find(x=>x.market===arg);
     setDeskFocus({market:arg,day:m.day});selected=filter=step='';limit=12;expanded=false;deskHistory=[];
     if(page!=='home')return navigate('home');
   } else if(key==='step')step=arg;
   else if(key==='day'&&r)return ontologyView.open({market:r.market,day:r.day});
   else if(key==='settings'&&r)return jump('strategy');
   else if(key==='power'){
     const block=byId('usPowerDetails');
     if(block)block.open=true;
     return document.querySelector('.us-power')?.scrollIntoView({block:'center'});
   }
   else if(key==='checks'){deskHistory=[];return navigate('checks');}
   else if(key==='filter'){filter=arg;selected='';limit=12;expanded=false;}
   else if(key==='more')limit+=20;
   else if(key==='row'){listY=scrollY;selected=arg;expanded=true;setDeskFocus(rows.find(x=>x.key===arg));}
   else if(key==='list')expanded=false;
   else if(key==='back')return restore();
   else if(key==='clear'){clearDeskState();if(page==='markets'){marketView.leave();marketView.refresh();}}
   else if(key==='check'){
     const c=checks[Number(arg)]; if(!c)return;
     if(c.orderId)return chooseOrder(c.orderId);
     const m=snapshot.automation?.markets.find(x=>x.market===c.market);
     const to=({market:'markets',evaluation:'evaluations',aiops:'aiops',order:'journal'})[c.action]||'account';
     const previous=deskFocus;
     deskFocus=null;
     jump(to);
     if(deskHistory.length)deskHistory.at(-1).focus=previous;
     if(m)setDeskFocus({market:m.market,day:m.day});
     if(to==='markets'&&m)marketView.show(m.market,null);
     draw(snapshot);
     return;
   }else if(key==='market'&&r?.symbol)return jump('markets');
   else if(key==='performance'&&r?.symbol)return jump('portfolio');
   else if(key==='timeline'||key==='order'&&r?.orderId)return jump('journal');
   else if(key==='record')return chooseOrder(arg);
   else if(key==='assets')return jump('assets');
   else if(key==='proof'&&r)return r.decisionRef?ontologyView.decision(r.decisionRef,r.asOf):ontologyView.open(r);
   else if((key==='ax'||key==='preview')&&r){
     jump('ax');
     return chatView.draft(deskCore.inquiry(r),key==='preview');
   }
   else return;
   draw(snapshot);
   if(key==='list')window.scrollTo(0,listY);
   if(key==='row'&&matchMedia('(max-width:1179px)').matches)byId('deskMain').scrollIntoView();
 }
 document.addEventListener('click',e=>{
   const el=e.target.closest('[data-desk]'); if(el)click(el.dataset.desk);
 });
 let listY=0;
 return {draw,menu,orderSelect,instrument,put,reset,pageChanged(){expanded=false;},received(){lastAt=new Date().toISOString();disconnected=false;},
   disconnected(){disconnected=true;if(snapshot)status(snapshot)}};
})();
