"use strict";
// Private reads never post to the regular chat, action, or report publication endpoints.
const graphView = (() => {
  let panel=null;
  const api="/api/ai/quality/graph";
  const when=at=>new Date(at).toLocaleString("sv-SE",{timeZone:"Asia/Seoul"})+" KST";
  const labels={then:"판단 당시",outcome:"이후 결과",document:"관련 자료",limit:"확인 제한"};
  function originalLink(raw){
    if(typeof raw!=="string")return "";
    try{
      const url=new URL(raw);
      if(url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&["sbhnews.com","www.sbhnews.com"].includes(url.hostname))
        return '<a target="_blank" rel="noreferrer noopener" href="'+esc(url.href)+'">SBHNews 기사 원문 ↗</a>';
    }catch{}
    return "";
  }
  const describe={clarify:"확인 필요",denied:"조회 제한",unavailable:"조회 중단",insufficient:"기록 부족",conflict:"범위 변경"};
  const fresh=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
  function leave(){
    panel=null;
    const root=byId("graphPanel");
    if(root){root.hidden=true;root.replaceChildren();}
  }
  function open(preview,anchor){
    if(!session||!snapshot?.canManageStrategy||snapshot.mode==="live"||page!=="ax"){leave();return;}
    if(panel?.current()&&panel.preview===preview&&!anchor)return;
    leave();
    const root=byId("graphPanel"),token=session,gen=epoch,mode=snapshot.mode;
    const current=()=>panel?.current===current&&root.isConnected&&session===token&&gen===epoch&&
      page==="ax"&&snapshot?.canManageStrategy===true&&snapshot.mode===mode;
    panel={preview,current};
    root.hidden=false;
    root.innerHTML='<p class="meta" role="status">조회 범위를 확인하고 있습니다…</p>';
    const fail=e=>{
      if(!current())return;
      if(e?.status===401){signOut();return;}
      root.innerHTML='<div class="panel"><p role="status">조회 권한을 확인하지 못했습니다.</p><button type="button">다시 확인</button></div>';
      root.querySelector("button").onclick=()=>{leave();open(preview,anchor)};
    };
    request(api).then(config=>{
      if(!current())return;
      if(!config[preview?"preview":"read"]){
        root.innerHTML='<p class="meta">이 환경에서는 사용할 수 없습니다. 대화 탭의 조회 전용 기능을 이용하세요.</p>';
        return;
      }
      build(config);
    }).catch(fail);
    function build(config){
      const heading=preview?"보고서 미리보기":"근거 추적";
      const action=preview?"미리보기":"근거 조회";
      const path=preview?"/api/ai/quality/preview":api;
      const paid=(key,name,yes)=>'<label><input type="checkbox" id="'+key+'" '+(yes?'':'disabled')+'>'+name+
        (yes?' · 유료':' · 사용 불가')+'</label>';
      root.innerHTML='<section class="panel graph-form"><header><h2>'+heading+'</h2><span>'+(preview?"미발행":"조회 전용")+'</span></header>'+
        '<p class="meta">'+(preview?'보관함에 저장하거나 정기 발행하지 않습니다.':'주문이나 설정 변경 없이 판단과 결과를 원천 기록에서 확인합니다.')+'</p>'+
        '<form id="graphForm" autocomplete="off"><div class="graph-fields">'+
        (preview?'<label>양식<select id="graphKind"><option value="market_brief">장전 시장</option><option value="trade_review">매매 결과</option><option value="portfolio">포트폴리오</option></select></label>':'')+
        '<label>시장<select id="graphMarket"><option value="KR">국내</option><option value="US">미국</option></select></label>'+
        '<label>현지 거래일<input type="date" id="graphDay"></label>'+
        '<label>종목 · 선택<input id="graphSymbol" placeholder="코드 또는 이름" maxlength="60"></label>'+
        '<label>결과 기준 · KST<input id="graphTime" type="datetime-local" step="1"></label></div>'+
        '<div id="graphAnchor" hidden></div>'+
        '<label>'+(preview?'확인할 내용 · 선택':'질문')+'<textarea id="graphQuestion" rows="2" maxlength="600" '+
        (preview?'placeholder="확인할 자료를 입력하거나 선택한 양식으로 조회하세요."':'required placeholder="엔비디아 매수 판단에 실제 전달된 기사와 체결 결과를 보여 줘."')+'></textarea></label>'+
        '<div class="graph-bottom"><div class="graph-paid">'+paid("graphGPT","GPT로 근거 순서 정리",config.paid)+
        paid("graphVector","의미 검색",config.embedding)+'</div><button class="primary" id="graphSubmit" type="submit">'+action+'</button></div>'+
        '<p class="meta" id="graphFee"></p></form></section><div role="status" id="graphStatus"></div>'+
        '<div id="graphAnswer"></div>';
      const q=byId("graphQuestion"),market=byId("graphMarket"),day=byId("graphDay"),symbol=byId("graphSymbol"),
        at=byId("graphTime"),send=byId("graphSubmit"),status=byId("graphStatus"),answer=byId("graphAnswer"),
        form=byId("graphForm"),gpt=byId("graphGPT"),vector=byId("graphVector"),selected=byId("graphAnchor");
      let version=0,busy=false,decision=anchor?.decision;
      const clear=()=>{
        version++;answer.onclick=null;answer.replaceChildren();status.textContent="";
        send.disabled=busy;
        vector.disabled=!config.embedding||!!decision||!!symbol.value.trim();
        if(vector.disabled)vector.checked=false;
        byId("graphFee").textContent=gpt.checked||vector.checked
          ?"선택한 호출에는 등록된 API 요금이 적용됩니다. 근거 열람에는 추가 호출이 없습니다."
          :"저장된 기록만 조회합니다. 시각을 비우면 현재까지의 결과를 확인합니다.";
      };
      const release=()=>{
        decision=undefined;selected.hidden=true;selected.replaceChildren();
        market.disabled=day.disabled=symbol.disabled=false;
        clear();
      };
      if(anchor){
        market.value=anchor.market;day.value=anchor.day;symbol.value=anchor.symbol;
        if(anchor.asOf)at.value=when(anchor.asOf).slice(0,19).replace(" ","T");
        market.disabled=day.disabled=symbol.disabled=true;
        selected.hidden=false;
        selected.innerHTML='<span>조회 범위 · '+esc([marketName(anchor.market),anchor.day,anchor.symbol,decision].filter(Boolean).join(' · '))+'</span><button type="button">연결 해제</button>';
        selected.querySelector("button").onclick=release;
        if(preview)byId("graphKind").value="trade_review";
        q.value=preview?"판단과 주문 접수, 누적 체결 내역을 구분해서 정리해 줘.":"선택한 기록의 판단 근거와 주문 접수 및 누적 체결 결과를 알려줘.";
        q.focus();
      }
      clear();
      form.addEventListener("input",clear);
      form.addEventListener("change",clear);
      const valid=v=>current()&&v===version;
      function explain(r){
        answer.onclick=null;
        answer.replaceChildren();
        status.textContent=(describe[r.status]||"조회 중단")+" · "+(r.reason||"조회 범위를 확인하세요.");
        if(r.status==="clarify"&&!decision&&r.choices?.length){
          answer.innerHTML='<div class="controls">'+r.choices.map(s=>'<button type="button" data-choice="'+esc(s)+'">'+esc(s)+'</button>').join("")+'</div>';
          answer.onclick=e=>{
            const option=e.target.closest("button[data-choice]");
            if(!option||!current())return;
            symbol.value=option.dataset.choice;clear();q.focus();
          };
        }
      }
      function draw(r,body){
        const groups=[...new Set(r.claims.map(c=>c.group))];
        answer.innerHTML='<section class="panel graph-claims"><header><h2>'+esc((r.market==="US"?"미국":"국내")+" · "+r.day)+'</h2>'+
          '<span>'+esc(r.model||"서버 직접 확인")+'</span></header><p class="meta">결과 기준 '+esc(when(r.asOf))+' · '+esc(r.search)+'</p>'+
          (r.warning?'<p class="graph-note">'+esc(r.warning)+'</p>':'')+
          groups.map(group=>'<section class="graph-group"><h3>'+esc(labels[group]||group)+'</h3>'+
            r.claims.filter(c=>c.group===group).map(c=>'<div class="graph-claim"><p>'+esc(c.text)+'</p><div>'+
              c.factIds.map(id=>'<button aria-label="근거 '+esc(id)+' 확인" type="button" data-proof="'+esc(id)+'">'+esc(id)+'</button>').join("")+
              '</div></div>').join("")+'</section>').join("")+'</section>'+
          '<aside class="panel graph-detail" id="graphProof"><h3>문장별 근거</h3><p class="meta">문장 옆의 근거 번호를 선택하면 현재 열람 권한과 판본을 다시 확인합니다.</p></aside>';
        answer.onclick=async e=>{
          const b=e.target.closest("button[data-proof]");
          if(!b||!current())return;
          const id=b.dataset.proof,v=++version,box=byId("graphProof");
          for(const el of answer.querySelectorAll("[data-proof]"))el.setAttribute("aria-pressed",String(el.dataset.proof===id));
          box.textContent="열람 권한과 판본 확인 중…";
          try{
            const latest=await request(path,{...body,recheck:true});
            if(!valid(v))return;
            if(latest.status!=="ready")return explain(latest);
            const f=latest.facts.find(x=>x.id===id);
            if(!f||!latest.proof||latest.proof!==r.proof)return explain({status:"denied",reason:"근거가 변경됐습니다. 다시 조회하세요."});
            const rows=[["대상",f.subject],["항목",f.label],["확인값",String(f.value)+(f.unit?" "+f.unit:"")],
              ["확인 시각",when(f.knownAt)],["판본",f.revision],["자료 위치",f.locator],["원천",f.root]];
            box.innerHTML='<header><h3>문장별 근거</h3><span>'+esc(id)+'</span></header><dl>'+
              rows.filter(([,value])=>value!=null).map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+esc(value)+'</dd></div>').join("")+
              '</dl><h3>연결 경로</h3><ol>'+f.path.map(s=>'<li>'+esc(s)+'</li>').join("")+'</ol>'+
              (f.excerpt?'<h3>허용 발췌</h3><p>'+esc(f.excerpt)+'</p>':'')+originalLink(f.url);
            box.scrollIntoView({block:"nearest"});
          }catch(err){
            if(!valid(v))return;
            if(err.status===401)return fail(err);
            explain({status:"denied",reason:"근거를 다시 확인하지 못했습니다."});
          }
        };
      }
      form.onsubmit=async e=>{
        e.preventDefault();
        if(!current()||busy)return;
        clear();
        if(!preview&&!q.value.trim()){q.focus();return;}
        const body={requestId:fresh(),market:market.value,question:q.value.trim(),useModel:gpt.checked,semantic:vector.checked};
        if(preview)body.kind=byId("graphKind").value;
        if(day.value)body.day=day.value;
        if(decision)body.decision=decision;
        if(symbol.value.trim()&&!decision)body.symbol=symbol.value.trim();
        if(at.value){
          const d=new Date(at.value+"+09:00");
          if(!Number.isFinite(+d)||+d>Date.now()){status.textContent="현재까지의 결과 기준 시각을 입력하세요.";return;}
          body.asOf=decision&&anchor?.asOf&&at.value===when(anchor.asOf).slice(0,19).replace(" ","T")?anchor.asOf:d.toISOString();
        }
        if((body.useModel||body.semantic)&&!confirm("등록된 API로 "+[body.useModel?"GPT 정리 1회":"",body.semantic?"질문 임베딩 최대 1회":""].filter(Boolean).join(" · ")+"를 요청할까요? 선택한 자료를 전송하며 요금이 발생할 수 있습니다."))return;
        busy=send.disabled=true;
        const v=version;
        status.textContent="당시 자료와 결과 기록을 확인하고 있습니다…";
        try{
          const response=await request(path,body);
          if(!valid(v))return;
          if(response.status!=="ready")return explain(response);
          status.textContent="";
          draw(response,body);
        }catch(err){
          if(!valid(v))return;
          if(err.status===401)return fail(err);
          explain({status:"unavailable",reason:"응답을 확인할 수 없습니다. 자동으로 재요청하지 않았습니다."});
        }finally{
          busy=false;
          if(current()){send.disabled=false;gpt.checked=vector.checked=false;byId("graphFee").textContent="다음 조회는 저장된 기록만 사용합니다.";}
        }
      };
    }
  }
  return {open,leave};
})();
