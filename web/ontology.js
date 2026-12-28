// Authenticated read-only drill-down. Keep navigation local to the active dialog.
const ontologyView = (() => {
  const enabled = s => s?.canManageStrategy === true && s.mode !== 'live';
  const labels = {
    KR:'국내',US:'미국',buy:'매수',sell:'매도',hold:'명시적 보류',market_hold:'시장 보류',unselected:'미선정',invalid:'판독 불가',
    present:'기록 확인',absent:'기록 없음',missing:'기록 누락',orphan:'연결 누락',verified:'전달 검증',restricted:'권한 제한',mismatch:'기록 불일치',
    waiting:'대기',failed:'실패',committed:'확정',adopted:'채택한 제안',signal:'시그널',owner_chat:'AX 대화',external:'외부 주문',unresolved:'출처 미확인',
    unlinked:'연결 미확인',not_observed:'관측 없음',uncertain:'확인 필요',partial:'부분 체결',filled:'체결',cancelled:'취소',rejected:'거절',open:'접수',
    pending:'승인 대기',no_candidate:'주문 후보 없음',not_submitted:'미제출',sending:'제출 중',not_sent:'미전송',blocked:'차단',dismissed:'거부',
    news:'뉴스',disclosure:'공시',financial:'재무',ready:'평가 완료',
    paused:'일시 중지',aigate:'AI 매수 제한',risk:'위험 공시·거래소 제한',mandate:'위임 한도 확인 대기',
    closed:'정규장 외',quote:'직전 시세 조회 실패',submitted:'증권사 접수',error:'검사 오류',
    reduced:'수량 축소',stopped:'중지',quantity:'주문 가능 수량 제한',budget:'예산 제한',unknown:'미확인'
  };
  const label = x => Object.hasOwn(labels,x) ? labels[x] : x ?? '미확인';
  const val = (x,u='') => x==null ? '미확인' : (typeof x==='number' ? x.toLocaleString('ko-KR',{maximumFractionDigits:4}) : x)+u;
  const shares = x => val(x,'주');
  const observation = x => [time(x.at),label(x.status),'누적 '+shares(x.filled),
    x.receipt===true?'접수 근거 확인':x.receipt===false?'접수 근거 미확인':null,x.ref].filter(Boolean).join(' · ');
  const time = x => x ? new Date(x).toLocaleString('sv-SE',{timeZone:'Asia/Seoul'})+' KST' : '미확인';
  const text = x => '<p>'+esc(x)+'</p>';
  const button = (op,content,attrs='') => '<button type="button" data-onto="'+op+'" '+attrs+'>'+content+'</button>';
  const route = (market,symbol='',day='') => 'data-om="'+esc(market)+'" data-os="'+esc(symbol)+'" data-od="'+esc(day)+'"';
  const quick = (market,symbol,day) => button('open','판단 추적',route(market,symbol,day));
  const section = (title,content) => '<section><h3>'+esc(title)+'</h3>'+content+'</section>';
  const fields = obj => '<dl>'+Object.entries(obj).map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v??'미확인')+'</dd></div>').join('')+'</dl>';
  const bar = html => '<div class="onto-bar">'+html+'</div>';
  const links = xs => '<div class="onto-links">'+xs.join('')+'</div>';
  const link = (action,ref,name,info) => button(action,'<span>'+esc(name)+'</span><b>'+esc(info)+' ›</b>','data-oref="'+esc(ref)+'"');
  const opts = (xs,current) => xs.map(x=>'<option value="'+esc(x)+'"'+(current===x?' selected':'')+'>'+esc(label(x))+'</option>').join('');
  const back = () => button('back','‹ 돌아가기');
  function decisions(d,q){
    const screen=d.screen, counts=screen?.counts??{};
    const filters=bar('<label>시장<select id="ontoMarket">'+opts(['KR','US'],d.market)+'</select></label>'+
      '<label>현지 거래일<input type="date" id="ontoDate" value="'+esc(d.day)+'" list="ontoDates"></label><datalist id="ontoDates">'+opts(d.days,d.day)+'</datalist>'+
      '<label>종목 코드<input id="ontoSymbol" maxlength="24" placeholder="전체" value="'+esc(q.symbol||'')+'"></label>'+
      '<label>단계<select id="ontoStage"><option value="">전체</option>'+opts([...new Set(['buy','sell','hold','market_hold','unselected','invalid',...Object.keys(counts),...(q.stage?[q.stage]:[])])],q.stage)+'</select></label>'+
      button('search','조회')+button('latest','최근 거래일'));
    const items=d.entries.map(x=>link('pick',x.ref,[x.name,x.symbol,x.rank?x.rank+'위':null].filter(Boolean).join(' · ')||'시장 전체',
      label(x.kind)+(x.kind==='market_hold'?' · '+label(x.side):'')+(x.proposed?' '+shares(x.proposed):'')));
    let selection = text('당시 선별 자료가 없어 제외 사유를 확인할 수 없습니다.');
    if(screen){
      const end=screen.offset+screen.items.length;
      selection=text([label(screen.stage),time(screen.at),val(screen.attempts,'회 시도'),screen.message].filter(Boolean).join(' · '))+
        fields(counts)+'<details'+(!items.length?' open':'')+'><summary>선별 결과 '+esc(val(screen.total,'건'))+'</summary>'+
        '<ul>'+screen.items.map(x=>'<li>'+esc(x.symbol+' · '+x.reason+(x.rank?' '+x.rank+'위':''))+'</li>').join('')+'</ul>'+
        bar((screen.offset?button('prev','이전 50건'):'')+(end<screen.total?button('next','다음 50건'):''))+'</details>';
    }
    return filters+fields({'기록':label(d.capture),'자료 기준':time(d.marketCutoff),'판단 시각':time(d.decidedAt)})+
      section('AI 판단 · '+items.length+'건',items.length?links(items):text('조건에 맞는 판단이 없습니다. 선별 결과와 자료 수집 상태를 확인하세요.'))+
      section('1차 후보 선별 · 전체 집계',selection);
  }
  function docs(rows,delivered){
    if(!rows.length)return text('확인 가능한 자료가 없습니다.');
    return links(rows.map(x=>{
      const ref=delivered?x.edition:x.ref;
      return ref?link('edition',ref,x.title,delivered?x.path:label(x.kind)+' · v'+x.revision):text(x.title+' · 판본 미확인');
    }));
  }
  function identity(l){
    return l?fields({'상장명':l.name,'발행사':l.issuer?.name,'업종':l.sector?.name,'별칭':l.aliases?.join(', ')||'없음'}):text('해당 시점의 종목 연결을 확인할 수 없습니다.');
  }
  function detail(d,q,parent){
    const p=d.power,b=p?.basket,e=d.execution,o=d.outcome,u=d.market==='US'?' USD':' 원';
    const when=q.outcomeAsOf?time(q.outcomeAsOf).slice(0,19).replace(' ','T'):'';
    return bar((parent?back():'')+'<strong>'+esc([d.day,label(d.market),d.name||d.symbol||'시장 전체',label(d.kind),d.kind==='market_hold'?label(d.side):null].filter(Boolean).join(' · '))+'</strong>')+
      bar('<span>결과 기준 '+esc(time(d.outcomeAsOf))+'</span><strong id="ontoNewer" role="status"></strong>'+button('now','최신으로'))+
      bar(button('ask','이 판단에 질문',route(d.market,d.symbol||'',d.day)+' data-oref="'+esc(q.ref)+'" data-at="'+esc(d.outcomeAsOf||q.outcomeAsOf||'')+'"'))+
      '<blockquote>'+esc(d.reason||'기록된 근거를 확인할 수 없습니다.')+'</blockquote>'+
      fields({'판단 시각':time(d.decidedAt),'자료 기준':time(d.marketCutoff)+(d.cutoffExact?'':' · 추정'),'모델':d.model,'전략':d.strategy,'프롬프트':d.prompt,'전달 검증':label(d.delivery)})+
      (d.symbol?section('판단 당시 종목과 구매력',identity(d.listing)+fields({'종가 기준일':d.closeDay,'종가':val(d.close,u),'가격 판본':d.priceRevision?.revision,
        '전달한 보유량':shares(d.sent?.held),'전달한 구매력':shares(d.sent?.buyable),'구매력 조회':time(p?.at),'주문 가능':shares(p?.shares),
        ...(d.market==='US'?{'달러 예수금만으로 추정':shares(p?.estimate),'환전 후 가능':shares(p?.afterExchangeShares)}:{}),
        '제안 수량':shares(d.proposed),'지정가':val(d.price,u),'검사 후':shares(d.allowed),'제한 사유':d.blocked?label(d.blocked):'기록 없음'})+
       (b?fields({'공동 예산':val(b.budgetUsd,' USD'),'적용 환율':val(b.exchangeRate,' 원'),'원화':val(b.cashKrw,' 원'),'달러':val(b.cashUsd,' USD'),'조회 시각':time(b.checkedAt)}):'')):'')+
      section('모델에 전달된 자료',text('전달 여부와 실제 인용은 별개입니다. 문서별 인용 여부는 확인되지 않습니다.')+docs(d.documents,true))+
      bar('<label>결과 기준 시각 · KST<input id="ontoAsOf" type="datetime-local" required step="1" value="'+esc(when)+'"></label>'+button('asof','시점 조회'))+
      section('주문 검사와 체결',text('결과 기준 '+time(d.outcomeAsOf))+fields({'주문 상태':label(e.status),'주문 수량':shares(e.quantity),
        [e.receipt===false?'관측 수량 · 접수 미확인':'누적 체결']:shares(e.filled),
        '마지막 관측':time(e.observedAt),'오너 지시':e.directed?'확인':'기록 없음'})+
        e.checks.map(c=>text([time(c.at),label(c.status),val(c.attempts,'회'),c.sent===true?'전송':c.sent===false?'미전송':'전송 미확인',
          '가능 '+shares(c.available),'요청 '+shares(c.quantity),'지정가 '+val(c.limitPrice,u),c.detail].filter(Boolean).join(' · '))).join('')+
        (e.observations.length?'<details><summary>체결 관측 이력 · 최신순</summary>'+e.observations.map(x=>text(observation(x))).join('')+'</details>':''))+
      (d.otherSources.length?section('별도 경로 주문 · 이 판단의 성과에서 제외',d.otherSources.map(x=>text([label(x.source),label(x.side),label(x.status),'누적 '+shares(x.filled),...x.reports].join(' · '))).join('')):'')+
      section('거래일별 성과',o?text('발행본 '+o.revision+' · '+time(o.asOf)+(o.stale?' · 갱신 필요':''))+o.rows.map(x=>fields({['D+'+x.horizon]:x.day||label(x.state),'종목':val(x.stockPct,'%'),[x.benchmark||'지수']:val(x.indexPct,'%'),'초과 수익률':val(x.relative,'%p')})).join(''):text('이 시점에 확인할 수 있는 성과 발행본이 없습니다.'));
  }

  function health(d){
    const s=d.stats;
    const fraction=(n,total)=>total?n+' / '+total:'대상 없음';
    return fields({'종목':s.listings,'발행사':s.issuers,'문서 판본':s.editions,'후보 연결 누락':fraction(s.missingCandidates,s.candidateCount),'최근 동기화':time(s.lastSync)})+
      (d.markets.map(m=>section(label(m.market)+' 판단 기록',fields({'확정':m.total,'원본 색인':fraction(m.indexed,m.total),'전달 검증':fraction(m.verified,m.total),'원본 누락':m.missing,'표식 누락':m.orphans,'검사':time(m.lastCheck)})+quick(m.market))).join('')||text('확인할 판단 기록이 없습니다.'));
  }
  function edition(d){
    return back()+section(d.title,fields({'종류':label(d.kind),'판본':d.revision,'출처':d.sourceRef,'확인 가능 시각':time(d.knownAt),'기록 시각':time(d.recordedAt)})+
      text(d.excerpt||'발췌문 제공 범위 밖입니다.')+d.mentions.map(x=>text([label(x.market),x.symbol,x.locator,x.relation].join(' · '))).join(''));
  }
  const pages={
    decisions:['판단 추적',decisions],decision:['판단 근거와 결과',detail],
    listing:['현재 종목 정보',d=>identity(d.listing)+section('최근 연결 자료',docs(d.editions,false))],
    edition:['문서 판본',edition],'ontology-health':['판단 기록 점검',health]
  };
  const decisionKey = /^decision:plan-(KR|US)-(\d{4}-\d{2}-\d{2}):(S[1-9]\d{0,6}|market-buy|market-sell)$/;
  const validTime = at => typeof at==='string' && /(Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(Date.parse(at));
  const current = ctx => dialogContext===ctx && epoch===ctx.gen && enabled(snapshot) &&
    snapshot.mode===ctx.mode && byId('detail').open;
  const display = (ctx,html) => dialog(pages[ctx.view][0],'<div class="onto">'+html+'</div>',ctx);
  function failure(ctx,status){
    ctx.anchor=null;
    ctx.checkedAt=null;
    const message={
      400:'판단 참조와 결과 기준 시각을 확인하세요.',
      401:'로그인 세션이 만료되었습니다. 다시 로그인하세요.',
      403:'열람 권한이 없거나 자료 제공이 철회되었습니다.',
      404:'해당 시점의 근거를 확인할 수 없습니다.',
      409:'요청한 회차와 원본이 일치하지 않습니다. 해당 판단을 다시 선택하세요.',
      503:'판단 근거 연결이 지연되고 있습니다. 잠시 후 다시 조회하세요.'
    }[status] || '기록을 조회하지 못했습니다. 연결 상태를 확인하세요.';
    const privateError=status===401||status===403;
    ctx.retry=!privateError && ![400,404,409].includes(status);
    display(ctx,text(message)+(!privateError && ctx.parent?back():'')+(ctx.retry?button('retry','다시 조회'):''));
  }
  // Validate the server's decision and cutoff before allowing a handoff to AX.
  // A missing or stale reference must never fall back to the latest decision.
  async function load(ctx,verify=false){
    const {view,query}=ctx;
    const key=view==='decision' && decisionKey.exec(query.ref);
    if(view==='decision' && (!key || (query.outcomeAsOf!=null && !validTime(query.outcomeAsOf))))return failure(ctx,400);
    try{
      const params=new URLSearchParams(Object.entries(query).filter(([,x])=>x!=null&&x!==''));
      const data=await request('/api/semantic/'+view+(params.size?'?'+params:''));
      if(!current(ctx))return;
      if(view==='decision'){
        if(data.ref!==query.ref || data.market!==key[1] || data.day!==key[2] || !validTime(data.outcomeAsOf) ||
          (query.outcomeAsOf && Date.parse(query.outcomeAsOf)!==Date.parse(data.outcomeAsOf)) ||
          data.delivery==='mismatch')return failure(ctx,409);
        if(data.delivery==='restricted' || (verify && ctx.verified && data.delivery!=='verified'))return failure(ctx,403);
        ctx.verified=data.delivery==='verified';
        ctx.query={...query,outcomeAsOf:data.outcomeAsOf};
        if(!verify)ctx.anchor={market:data.market,day:data.day,symbol:data.symbol||'',side:data.side,
          candidateId:data.candidateId,order:data.execution.order,unlinked:data.execution.status==='unlinked'};
      }
      if(view==='edition' && data.ref!==query.ref)return failure(ctx,409);
      if(view==='decisions')ctx.query={...query,day:data.day};
      if(view==='decision'||view==='edition')ctx.checkedAt=Date.now();
      if(verify)return;
      display(ctx,pages[view][1](data,ctx.query,ctx.parent));
      if(ctx.anchor)notifyLater(ctx,snapshot);
    }catch(err){
      if(current(ctx))failure(ctx,err.status);
    }
  }
  function notifyLater(ctx,s){
    const a=ctx.anchor;
    if(!a?.candidateId || a.unlinked)return;
    const o=s.orders?.find(x=>x.market===a.market && x.tradingDate===a.day && x.symbol===a.symbol &&
      x.side===a.side && x.origin==='strategy' && x.source==='preopen' && x.candidateId===a.candidateId &&
      (!a.order || 'order:'+x.id===a.order));
    const at=Date.parse(o?.updatedAt);
    if(!(at>(ctx.newest ?? Date.parse(ctx.query.outcomeAsOf))))return;
    ctx.newest=at;
    byId('ontoNewer').textContent='이후 주문 기록 있음 · '+time(o.updatedAt);
  }
  // News permissions can change without a new fill. Recheck only the displayed
  // revision on a regular snapshot, never on every quote or at a later cutoff.
  async function received(s){
    const ctx=dialogContext;
    if(ctx?.kind!=='ontology' || !byId('detail').open)return;
    if(!enabled(s) || ctx.mode!==s.mode || ctx.gen!==epoch){
      dialogContext=null;
      byId('dialogBody').replaceChildren();
      byId('detail').close();
      return;
    }
    if(ctx.anchor)notifyLater(ctx,s);
    if(ctx.checkedAt!=null && Date.now()-ctx.checkedAt>=30000){
      ctx.checkedAt=null;
      await load(ctx,true);
    }
  }
  async function show(view,query={},parent=null) {
    if(!enabled(snapshot))return;
    const ctx={kind:'ontology',view,query,parent,gen:epoch,mode:snapshot.mode};
    display(ctx,text('기록을 조회하고 있습니다…'));
    byId('detail').scrollTop=0;
    return load(ctx);
  }
  const decision=(ref,asOf)=>show('decision',{ref,outcomeAsOf:asOf});
  const open=({market='KR',symbol='',day=''}={})=>show('decisions',{market,symbol,day});
  document.addEventListener('click',e=>{
    const a=e.target.closest('[data-onto]');
    if(!a||!enabled(snapshot))return;
    const {onto,om:market,os:symbol,od:day,oref:ref}=a.dataset;
    if(onto==='open')return open({market,symbol,day});
    if(onto==='evaluated'&&ref&&a.dataset.at)return decision(ref,a.dataset.at);
    if(onto==='listing')return show('listing',{market,symbol});
    if(onto==='health')return show('ontology-health');
    const c=dialogContext;
    if(c?.kind!=='ontology'||!current(c))return;
    const q=c.query;
    if(onto==='ask'&&c.view==='decision'&&c.anchor&&q.ref===ref){
      const {market,symbol,day}=c.anchor;
      byId('detail').close();
      return chatView.askDecision({market,symbol,day,decision:ref,asOf:q.outcomeAsOf});
    }
    if(onto==='retry'&&c.retry)return show(c.view,q,c.parent);
    if(onto==='back'&&c.parent)return show(c.parent.view,c.parent.query,c.parent.parent);
    if(onto==='pick')return show('decision',{ref},c);
    if(onto==='edition')return show('edition',{ref,decision:c.view==='decision'?q.ref:null},c);
    if((onto==='asof'||onto==='now')&&c.anchor){
      const el=byId('ontoAsOf');
      if(onto==='asof'&&!el.reportValidity())return;
      const at=onto==='asof'&&el.value?new Date(el.value+'+09:00'):null;
      if(at&&(!Number.isFinite(+at)||+at>Date.now())){byId('dialogError').textContent='현재까지의 시각을 입력하세요.';return;}
      return show('decision',{ref:q.ref,outcomeAsOf:at?.toISOString()},c.parent);
    }
    if(onto==='next'||onto==='prev')return show('decisions',{...q,offset:Math.max(0,(q.offset||0)+(onto==='next'?50:-50))});
    if(onto==='search'||onto==='latest')return show('decisions',{market:byId('ontoMarket').value,
      day:onto==='latest'?'':byId('ontoDate').value,symbol:byId('ontoSymbol').value.trim().toUpperCase(),stage:byId('ontoStage').value});
  });
  return {
    open,decision,received,
    home:s=>enabled(s)?bar('<strong>판단 추적</strong><span>후보 선별부터 주문·체결과 성과까지</span>'+button('open','국내',route('KR'))+button('open','미국',route('US'))):'',
    stock:(s,m,sym)=>enabled(s)?quick(m,sym)+button('listing','종목 연결 자료',route(m,sym)):'',
    evaluation:(r,asOf)=>!enabled(snapshot)?'':snapshot.mode==='paper'&&r.decisionRef&&asOf?
      button('evaluated','평가 시점의 판단·체결 근거','data-oref="'+esc(r.decisionRef)+'" data-at="'+esc(asOf)+'"'):
      quick(r.market,r.symbol||'',r.day),
    health:()=>enabled(snapshot)?bar('<strong>금융 온톨로지</strong>'+button('health','판단 기록 점검')):''
  };
})();
