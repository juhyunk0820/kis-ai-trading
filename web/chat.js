"use strict";
const chatView = (() => {
  let installed = false, owner = false, tab = "chat", generation = 0, listVersion = 0, readVersion = 0;
  let threads = [], nextList = null, current = "", turns = [], older = null;
  let sending = false, loading = false, actionBusy = "", initialized = false, pollTimer, docked = false;
  // passwords: typed into live order cards, kept only in memory until the card is answered (redraws rebuild the card).
  const drafts = new Map(), tickets = new Map(), selections = new Map(), passwords = new Map();
  const freshKey = () => typeof crypto.randomUUID === "function" ? crypto.randomUUID() :
    Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,"0")).join("");
  // The conversation room lives on the AX page, or in the floating panel (docked) on any other page.
  const active = () => installed && (docked || (page==="ax" && tab==="chat")) && !!session;
  const currentRequest = (run,id) => installed && generation===run && current===id;
  const err = message => { byId("threadError").textContent=message; };
  const busy = () => sending || !!actionBusy || loading || turns.some(t=>t.status==="pending");
  const updateControls = () => {
    const button=byId("threadSend");
    button.disabled=busy() || !byId("threadQuestion").value.trim();
    button.setAttribute("aria-busy",String(sending));
    byId("threadNew").disabled=sending || !!actionBusy;
  };
  const actionLabels={pending:"확인 대기",processing:"처리 중",done:"처리 완료",cancelled:"거부",failed:"처리 실패",expired:"만료"};
  const itemLabels={pending:"승인 대기",invalid:"조건 확인 필요",approved:"승인",processing:"처리 중",done:"처리 완료",skipped:"제외",failed:"실패"};
  const openStatuses=["open","partial","unknown","sending","uncertain"];
  const watches = a => !!a && (["pending","processing"].includes(a.status) ||
    openStatuses.includes(a.orderStatus) || a.items?.some(i=>openStatuses.includes(i.orderStatus)));
  const reportButton=id=>id?'<button type="button" data-open-chat-report="'+esc(id)+'">평가서 열기</button>':"";
  function batchRows(a) {
    const selected=selections.get(a.id) || new Set();
    const totals=new Map();
    for (const i of a.items) if (selected.has(i.id) && i.currency && i.amount!=null) totals.set(i.currency,(totals.get(i.currency)||0)+i.amount);
    return '<div class="thread-batch">'+a.items.map(i=>{
      const choose=a.status==="pending" && i.state==="pending";
      const label=choose?'<label><input type="checkbox" data-pick-batch="'+esc(a.id)+'" value="'+esc(i.id)+'"'+
        (selected.has(i.id)?' checked':'')+(actionBusy?' disabled':'')+'> '+esc(i.title)+'</label>':'<strong>'+esc(i.title)+'</strong>';
      return '<div class="thread-batch-item">'+label+'<p>'+esc(i.description)+'</p><small>'+
        esc(i.result || (a.status==="expired" && i.state==="pending"?"만료":itemLabels[i.state]||i.state))+'</small>'+reportButton(i.reportId)+'</div>';
    }).join("")+'</div>'+(a.status==="pending" && totals.size?note("선택 주문 예상 금액 · "+[...totals].map(([currency,sum])=>
      new Intl.NumberFormat("ko-KR",{maximumFractionDigits:8}).format(sum)+" "+currency).join(" · ")):"");
  }
  function actionCard(a) {
    if (!a) return "";
    return '<div class="thread-action"><strong>'+esc(a.title)+'</strong><p>'+esc(a.description)+'</p>'+
      (a.orderStatus?'':'<small>'+esc(actionLabels[a.status] || a.status)+(a.status==="pending"?' · '+esc(clock(a.expiresAt))+'까지':'')+'</small>')+
      (a.result?'<p>'+esc(a.result)+'</p>':'')+reportButton(a.reportId)+(a.items?batchRows(a):"")+(a.status==="pending"?
        (a.passwordRequired?'<label class="card-password">실전 주문 · 오너 비밀번호<input type="password" data-card-password="'+esc(a.id)+'" autocomplete="off"'+
          (actionBusy?' disabled':'')+'></label>':'')+
        '<div class="controls"><button type="button" class="primary" data-confirm-turn="'+esc(a.id)+'"'+
        (actionBusy || (a.items && !selections.get(a.id)?.size)?' disabled':'')+'>'+esc(a.confirmLabel || "실행 확인")+'</button>'+
        '<button type="button" data-cancel-turn="'+esc(a.id)+'"'+(actionBusy?' disabled':'')+'>거부</button></div>':'')+'</div>';
  }
  function drawTurns(scroll = false) {
    const box=byId("threadTurns"), pos=box.scrollTop;
    byId("threadTitle").textContent=threads.find(t=>t.id===current)?.title || "새 대화";
    byId("earlierTurns").hidden=!older;
    box.innerHTML=turns.length ? turns.map(t=>'<article class="thread-turn"><div class="thread-user"><small>나</small><p>'+
      esc(t.question)+'</p></div><div class="thread-answer"><small>AX</small>'+
      (t.status==="pending"?note("답변을 작성하고 있습니다…"):t.status==="interrupted"?note("이전 답변이 중단되었습니다."):
        archiveView.markdown(t.blocks,t.answer))+(t.status==="failed"?note("답변 실패"):"")+refList(t.sources)+
      (owner&&t.status==="answered"&&/^\d+$/.test(t.id)&&t.sources?.length?'<details class="audit"><summary>근거 보기</summary><div></div></details>':"")+actionCard(t.action)+
      '</div></article>').join("") : note("보유 종목을 물어보거나 “SK하이닉스 1주만 매수해봐”, “국내 후보 수를 10개로 변경해줘”, “자율 매매 일시중지”, “비상 정지”처럼 요청하세요. 변경 사항은 대화에서 승인한 후 적용됩니다.");
    if(owner)for(const [i,el] of Array.from(box.querySelectorAll(".thread-answer")).entries()){
      lineageView.linkify(el);
      const details=el.querySelector("details.audit"),id=turns[i].id;
      if(details)details.ontoggle=async()=>{
        if(!details.open||details.dataset.loaded)return;
        const panel=details.querySelector("div");
        panel.textContent="자료 확인 중…";
        try {
          const r=await request("/api/ai/quality/checks/"+id);
          if(!details.isConnected)return;
          details.dataset.loaded="1";
          panel.innerHTML=r.then.map(s=>note(s)).join("")+(r.now.length?
            '<details><summary>현재 저장된 같은 날짜의 종가와 비교</summary>'+r.now.map(s=>note(s)).join("")+'</details>':"");
        }catch(e){panel.textContent=e.message;}
      };
    }
    for (const el of box.querySelectorAll("[data-card-password]")) el.value=passwords.get(el.dataset.cardPassword)||"";
    box.scrollTop=scroll ? box.scrollHeight : pos;
    updateControls();
  }
  function drawList() {
    byId("threadList").innerHTML=threads.map(t=>'<button type="button" data-thread="'+esc(t.id)+'" aria-pressed="'+(current===t.id)+'">'+
      esc(t.title)+'</button>').join("");
    byId("threadMore").hidden=!nextList;
  }
  async function list(more = false) {
    if (!owner) return;
    const version=++listVersion;
    try {
      const data=await request("/api/threads"+(more && nextList?"?before="+encodeURIComponent(nextList):""));
      if (!installed || listVersion!==version) return;
      threads=more ? [...threads,...data.items.filter(x=>!threads.some(t=>t.id===x.id))] : data.items;
      nextList=data.next;drawList();
      if (!initialized) { initialized=true; select(threads[0]?.id || freshKey(),!!threads.length); }
      else byId("threadTitle").textContent=threads.find(t=>t.id===current)?.title || byId("threadTitle").textContent;
    } catch(e) { if(installed && version===listVersion)err(e.message); }
  }
  async function read(more=false, passive=false) {
    const id=current, run=generation, box=byId("threadTurns");
    if(!owner || !id || (more && !older)) return;
    const version=++readVersion;
    const currentRead=()=>version===readVersion && currentRequest(run,id);
    if(!passive){loading=true;updateControls();}
    try {
      const value=await request("/api/threads/"+encodeURIComponent(id)+(more?"?before="+encodeURIComponent(older):""));
      if(!currentRead()) return;
      const height=box.scrollHeight,pos=box.scrollTop;
      const following=height-pos-box.clientHeight<40;
      if(more) turns=[...value.items,...turns.filter(t=>!value.items.some(v=>v.id===t.id))];
      else if(passive) {
        const newIds=new Set(value.items.map(t=>t.id));
        turns=[...turns.filter(t=>!newIds.has(t.id)),...value.items];
      } else turns=value.items;
      if(!passive || turns.length<=30) older=value.next;
      drawTurns(!more && (!passive || following));
      if(more)box.scrollTop=pos+(box.scrollHeight-height);
      byId("threadTitle").textContent=value.title;
    } catch(e) { if(currentRead() && !(e.status===404 && !turns.length))err(e.message); }
    finally { if(currentRead()){loading=false;updateControls();} }
  }
  function select(id, existing) {
    if(sending || actionBusy) return;
    if(current)drafts.set(current,byId("threadQuestion").value);
    current=id;generation++;initialized=true;turns=[];older=null;loading=false;err("");
    byId("threadQuestion").value=drafts.get(id) || "";
    drawList();drawTurns();if(existing)void read();else byId("threadQuestion").focus();
  }
  async function submit() {
    const textarea=byId("threadQuestion"), question=textarea.value.trim();
    if(!current || !question || busy())return;
    if(question==="[조회]"){err("조회할 내용을 입력하세요.");return;}
    const id=current, run=generation;
    const ticket=tickets.get(id);
    const requestId=ticket?.question===question ? ticket.requestId : freshKey();
    tickets.set(id,{question,requestId});readVersion++;sending=true;err("");
    const local={id:requestId,requestId,question,answer:"",sources:[],status:"pending"};
    turns.push(local);textarea.value="";drawTurns(true);
    try {
      // From the floating panel the server also gets what is on screen ("이거 10주 사줘" on a chart).
      const context=docked && typeof screenContext==="function" ? screenContext() : undefined;
      const reply=await request("/api/ax",context?{question,threadId:id,requestId,context}:{question,threadId:id,requestId});
      if(!currentRequest(run,id))return;
      turns=turns.map(t=>t===local?reply:t);tickets.delete(id);drafts.delete(id);drawTurns(true);
    } catch(e) {
      if(!currentRequest(run,id))return;
      turns=turns.filter(t=>t!==local);textarea.value=question;err(e.message);drawTurns();
    } finally {
      if(currentRequest(run,id)){
        if(owner) {
          await read(false,true);
          if(!currentRequest(run,id))return;
          if(turns.some(t=>t.requestId===requestId)){tickets.delete(id);if(textarea.value===question)textarea.value="";}
          void list();
        }
        sending=false;updateControls();
      }
    }
  }
  async function act(message,operation) {
    if(!owner || actionBusy || sending || loading) return;
    const action=turns.find(t=>t.id===message)?.action;
    const stopping=action && action.id===message && action.status==="pending" && !action.items && !action.passwordRequired &&
      (action.stopControl==="halt" || action.stopControl==="pause");
    if(operation==='confirm'&&!stopping&&(typeof deskCanApprove!=='function'||!deskCanApprove())){
      err("계좌 연결과 최신 주문 상태를 확인한 뒤 다시 승인하세요.");return;
    }
    const run=generation,id=current;
    const selected=Array.from(selections.get(message)||[]);
    const password=passwords.get(message)||"";
    if(operation==="confirm" && action?.passwordRequired && !password){err("실전 주문은 카드에 오너 비밀번호를 입력한 뒤 승인하세요.");return;}
    readVersion++;actionBusy=message;err("");drawTurns();
    try {
      const result=await request("/api/chat-actions/"+encodeURIComponent(message)+"/"+operation,
        operation==="confirm" && action?.passwordRequired ? {selected,password} : {selected});
      if(currentRequest(run,id)){
        selections.delete(message);passwords.delete(message);
        turns=turns.map(t=>t.id===message?{...t,action:result.action}:t);
      }
    } catch(e){passwords.delete(message);if(currentRequest(run,id))err(e.message);}
    finally{if(currentRequest(run,id)){
      await read(false,true);
      if(currentRequest(run,id)){actionBusy="";drawTurns();}
    }}
  }
  function show(anchor) {
    const allowed=owner&&snapshot?.canManageStrategy===true&&snapshot.mode!=="live";
    if(!allowed&&(tab==="graph"||tab==="preview"))tab="chat";
    for(const key of ["graph","preview"]){
      const button=byId("ax-"+key);
      if(button){button.hidden=!allowed;button.setAttribute("aria-pressed",String(tab===key));}
    }
    if(allowed&&(tab==="graph"||tab==="preview"))graphView.open(tab==="preview",anchor);
    else graphView.leave();
    byId("turnWorkspace").hidden=tab!=="chat";
    for(const id of ["archive","data","actions"])byId(id).hidden=tab!=="reports";
    byId("axChatTab").setAttribute("aria-pressed",String(tab==="chat"));
    byId("axReportsTab").setAttribute("aria-pressed",String(tab==="reports"));
    if(tab==="reports")archiveView.sync(snapshot);
  }
  function install(s) {
    owner=s.canManageStrategy===true;installed=true;
    pollTimer=setInterval(()=>{
      if(active() && owner && !document.hidden && !loading && !sending && !actionBusy &&
          turns.some(t=>t.status==="pending" || watches(t.action)))void read(false,true);
    },3500);
    const root=byId("chatPage");
    root.innerHTML='<div class="controls thread-nav"><button type="button" id="axChatTab">대화</button><button type="button" id="axReportsTab">보고서 보관함</button>'+
      (owner?'<button type="button" id="ax-graph">근거 추적</button><button type="button" id="ax-preview">보고서 미리보기</button>':'')+'</div>'+
      '<section id="graphPanel" hidden></section>'+
      '<div id="turnWorkspace" class="thread-layout"><section class="thread-sidebar"><button type="button" id="threadNew">새 대화</button>'+
      '<h2>대화 목록</h2><div id="threadList"></div><button type="button" id="threadMore" hidden>이전 대화 더 보기</button></section>'+
      '<section class="thread-room"><h2 id="threadTitle">새 대화</h2><button type="button" id="earlierTurns" hidden>이전 메시지 더 보기</button>'+
      '<div id="threadTurns" aria-label="메시지" tabindex="0"></div><p role="status" id="threadError"></p>'+
      '<div id="threadChips" class="dock-chips" aria-label="추천 질문" hidden></div>'+
      '<form id="threadForm">'+(owner?'<button id="threadRead" type="button" title="이번 질문에서 주문·변경 카드 생성 금지">조회 전용</button>':'')+'<textarea aria-label="AX 메시지" id="threadQuestion" rows="2" maxlength="3000" placeholder="계좌에 대해 물어보세요"></textarea>'+
      '<button type="submit" class="primary" id="threadSend" aria-label="메시지 보내기" title="메시지 보내기 (Enter)" disabled>'+
      '<svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 9.6 21 3l-6.2 18-4.1-7.7L3 9.6ZM10.7 13.3 21 3"/></svg></button></form></section></div>';
    byId("threadNew").onclick=()=>select(freshKey(),false);
    byId("threadMore").onclick=()=>void list(true);
    byId("earlierTurns").onclick=()=>void read(true);
    if(owner) byId("threadRead").onclick=()=>{
      const q=byId("threadQuestion");
      if(!/^\[조회\]/.test(q.value))q.value="[조회] "+q.value;
      q.focus();updateControls();
    };
    byId("threadQuestion").oninput=updateControls;
    byId("threadQuestion").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing && e.keyCode!==229){e.preventDefault();void submit();}};
    byId("threadForm").onsubmit=e=>{e.preventDefault();void submit();};
    byId("threadList").onclick=e=>{const b=e.target.closest("[data-thread]");if(b)select(b.dataset.thread,true);};
    byId("threadTurns").onclick=e=>{const b=e.target.closest("button");if(b?.dataset.confirmTurn)void act(b.dataset.confirmTurn,"confirm");
      if(b?.dataset.cancelTurn)void act(b.dataset.cancelTurn,"cancel");
      if(b?.dataset.openChatReport)void archiveView.detail("reports",b.dataset.openChatReport);
    };
    byId("threadTurns").oninput=e=>{if(e.target.matches("[data-card-password]"))passwords.set(e.target.dataset.cardPassword,e.target.value);};
    byId("threadTurns").onchange=e=>{
      if (!e.target.matches("[data-pick-batch]")) return;
      const id=e.target.dataset.pickBatch, index=Number(e.target.value);
      const chosen=selections.get(id)||new Set();
      e.target.checked?chosen.add(index):chosen.delete(index);
      selections.set(id,chosen);
      const checkbox='[data-pick-batch="'+id+'"][value="'+index+'"]';
      drawTurns();
      byId("threadTurns").querySelector(checkbox)?.focus({preventScroll:true});
    };
    // 추천 질문(플레이북): 여러 기록을 이어 봐야 하는 질문. 누르면 입력칸에 넣고, 보내기는 오너가 누른다.
    byId("threadChips").onclick=e=>{const b=e.target.closest("button[data-chip]");if(!b)return;const q=byId("threadQuestion");q.value=b.dataset.chip;updateControls();q.focus();};
    if(owner)void request("/api/semantic/playbooks").then(r=>{const box=byId("threadChips");if(!box)return;
      box.innerHTML=r.playbooks.map(p=>'<button type="button" data-chip="'+esc(p.chip)+'" title="'+esc(p.title)+'">'+esc(p.title)+"</button>").join("");box.hidden=!r.playbooks.length;}).catch(()=>{});
    byId("axChatTab").onclick=()=>{tab="chat";show();};
    byId("axReportsTab").onclick=()=>{tab="reports";show();};
    if(owner)for(const key of ["graph","preview"])byId("ax-"+key).onclick=()=>{tab=key;show();};
    if(owner){current=freshKey();drawTurns();void list();}
    else {select(freshKey(),false);byId("threadList").textContent="합성 데모 대화는 이 화면에서만 유지됩니다.";}
  }
  function sync(s) {
    if(!installed)install(s);
    if(docked)undock();
    show();
  }
  /** Moves the conversation room (same thread, same state) into the floating panel. */
  function dock(holder, s) {
    if(!installed)install(s);
    const room=document.querySelector("#turnWorkspace .thread-room") || byId("threadTurns").closest(".thread-room");
    if(!room)return;
    holder.appendChild(room);docked=true;
    if(current && owner && !turns.length)void read(false,true);
    drawTurns(true);
  }
  function undock() {
    const room=document.querySelector("#axDock .thread-room");
    if(room)byId("turnWorkspace")?.appendChild(room);
    docked=false;
  }
  function reset() {
    graphView.leave();
    clearInterval(pollTimer);pollTimer=undefined;docked=false;
    installed=false;owner=false;generation++;listVersion++;tab="chat";threads=[];turns=[];current="";
    nextList=null;older=null;initialized=false;sending=false;actionBusy="";loading=false;drafts.clear();tickets.clear();selections.clear();passwords.clear();
    byId("chatPage").hidden=true;byId("chatPage").replaceChildren();
  }
  function askDecision(anchor){
    if(!session||!snapshot?.canManageStrategy||snapshot.mode==="live")return;
    navigate("ax");
    tab="graph";show(anchor);
  }
  function draft(anchor,preview=false){
    if(!installed||!session||page!=="ax")return;
    if(owner&&snapshot?.canManageStrategy&&snapshot.mode!=="live"){
      tab=preview?"preview":"graph";
      show(anchor);
      return;
    }
    if(preview)return;
    tab="chat";show();
    if(sending||actionBusy){err("진행 중인 대화가 끝난 뒤 다시 선택하세요.");return;}
    select(freshKey(),false);
    const field=byId("threadQuestion");
    field.value="[조회] "+[marketName(anchor.market),anchor.day,anchor.symbol,anchor.decision].filter(Boolean).join(" ")+" 판단 근거와 체결 결과를 확인해 줘.";
    updateControls();field.focus();
  }
  return {sync,reset,dock,undock,askDecision,draft,selectTab(next){tab=next;}};
})();
