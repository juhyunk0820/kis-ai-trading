"use strict";
const chatView = (() => {
  let installed = false, owner = false, tab = "chat", generation = 0, listVersion = 0, readVersion = 0;
  let threads = [], nextList = null, current = "", turns = [], older = null;
  let sending = false, loading = false, actionBusy = "", initialized = false, nextPoll = 0;
  const drafts = new Map(), tickets = new Map();
  const freshKey = () => typeof crypto.randomUUID === "function" ? crypto.randomUUID() :
    Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,"0")).join("");
  const active = () => installed && page==="ax" && tab==="chat" && !!session;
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
  function actionCard(a) {
    if (!a) return "";
    return '<div class="thread-action"><strong>'+esc(a.title)+'</strong><p>'+esc(a.description)+'</p>'+
      '<small>'+esc(actionLabels[a.status] || a.status)+(a.status==="pending"?' · '+esc(clock(a.expiresAt))+'까지':'')+'</small>'+
      (a.result?'<p>'+esc(a.result)+'</p>':'')+(a.status==="pending"?
        '<div class="controls"><button type="button" class="primary" data-confirm-turn="'+esc(a.id)+'"'+(actionBusy?' disabled':'')+'>'+esc(a.confirmLabel || "실행 확인")+'</button>'+
        '<button type="button" data-cancel-turn="'+esc(a.id)+'"'+(actionBusy?' disabled':'')+'>거부</button></div>':'')+'</div>';
  }
  function drawTurns(scroll = false) {
    const box=byId("threadTurns"), pos=box.scrollTop;
    byId("threadTitle").textContent=threads.find(t=>t.id===current)?.title || "새 대화";
    byId("earlierTurns").hidden=!older;
    box.innerHTML=turns.length ? turns.map(t=>'<article class="thread-turn"><div class="thread-user"><small>나</small><p>'+
      esc(t.question)+'</p></div><div class="thread-answer"><small>AX</small>'+
      (t.status==="pending"?note("답변을 작성하고 있습니다…"):t.status==="interrupted"?note("이전 답변이 중단되었습니다."):
        archiveView.markdown(t.blocks,t.answer))+(t.status==="failed"?note("답변 실패"):"")+refList(t.sources)+actionCard(t.action)+
      '</div></article>').join("") : note("보유 종목을 물어보거나 “SK하이닉스 1주만 매수해봐”, “국내 후보 수를 10개로 변경해줘”, “자동매매 일시중지”처럼 요청하세요. 변경 사항은 대화에서 승인한 후 적용됩니다.");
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
    const id=current, run=generation;
    const ticket=tickets.get(id);
    const requestId=ticket?.question===question ? ticket.requestId : freshKey();
    tickets.set(id,{question,requestId});readVersion++;sending=true;err("");
    const local={id:requestId,requestId,question,answer:"",sources:[],status:"pending"};
    turns.push(local);textarea.value="";drawTurns(true);
    try {
      const reply=await request("/api/ax",{question,threadId:id,requestId});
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
    const run=generation,id=current;
    readVersion++;actionBusy=message;err("");drawTurns();
    try {
      const result=await request("/api/chat-actions/"+encodeURIComponent(message)+"/"+operation,{});
      if(currentRequest(run,id))turns=turns.map(t=>t.id===message?{...t,action:result.action}:t);
    } catch(e){if(currentRequest(run,id))err(e.message);}
    finally{if(currentRequest(run,id)){
      await read(false,true);
      if(currentRequest(run,id)){actionBusy="";drawTurns();}
    }}
  }
  function show() {
    byId("turnWorkspace").hidden=tab!=="chat";
    for(const id of ["archive","data","actions"])byId(id).hidden=tab!=="reports";
    byId("axChatTab").setAttribute("aria-pressed",String(tab==="chat"));
    byId("axReportsTab").setAttribute("aria-pressed",String(tab==="reports"));
    if(tab==="reports")archiveView.sync(snapshot);
  }
  function install(s) {
    owner=s.canManageStrategy===true;installed=true;nextPoll=Date.now()+10000;
    const root=byId("chatPage");
    root.innerHTML='<div class="controls thread-nav"><button type="button" id="axChatTab">대화</button><button type="button" id="axReportsTab">보고서</button></div>'+
      '<div id="turnWorkspace" class="thread-layout"><section class="thread-sidebar"><button type="button" id="threadNew">새 대화</button>'+
      '<h2>대화 목록</h2><div id="threadList"></div><button type="button" id="threadMore" hidden>이전 대화 더 보기</button></section>'+
      '<section class="thread-room"><h2 id="threadTitle">새 대화</h2><button type="button" id="earlierTurns" hidden>이전 메시지 더 보기</button>'+
      '<div id="threadTurns" aria-label="메시지" tabindex="0"></div><p role="status" id="threadError"></p>'+
      '<form id="threadForm"><textarea aria-label="AX 메시지" id="threadQuestion" rows="2" maxlength="3000" placeholder="계좌에 대해 물어보세요"></textarea>'+
      '<button type="submit" class="primary" id="threadSend" aria-label="메시지 보내기" title="메시지 보내기 (Enter)" disabled>'+
      '<svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 9.6 21 3l-6.2 18-4.1-7.7L3 9.6ZM10.7 13.3 21 3"/></svg></button></form></section></div>';
    byId("threadNew").onclick=()=>select(freshKey(),false);
    byId("threadMore").onclick=()=>void list(true);
    byId("earlierTurns").onclick=()=>void read(true);
    byId("threadQuestion").oninput=updateControls;
    byId("threadQuestion").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing && e.keyCode!==229){e.preventDefault();void submit();}};
    byId("threadForm").onsubmit=e=>{e.preventDefault();void submit();};
    byId("threadList").onclick=e=>{const b=e.target.closest("[data-thread]");if(b)select(b.dataset.thread,true);};
    byId("threadTurns").onclick=e=>{const b=e.target.closest("button");if(b?.dataset.confirmTurn)void act(b.dataset.confirmTurn,"confirm");
      if(b?.dataset.cancelTurn)void act(b.dataset.cancelTurn,"cancel");};
    byId("axChatTab").onclick=()=>{tab="chat";show();};
    byId("axReportsTab").onclick=()=>{tab="reports";show();};
    if(owner){current=freshKey();drawTurns();void list();}
    else {select(freshKey(),false);byId("threadList").textContent="합성 데모 대화는 이 화면에서만 유지됩니다.";}
  }
  function sync(s) {
    if(!installed)install(s);
    show();
    if(active() && owner && !document.hidden && Date.now()>=nextPoll && !loading && !sending && !actionBusy){
      nextPoll=Date.now()+10000;
      if(turns.some(t=>t.status==="pending" || ["pending","processing"].includes(t.action?.status)))void read(false,true);
    }
  }
  function reset() {
    installed=false;owner=false;generation++;listVersion++;tab="chat";threads=[];turns=[];current="";
    nextList=null;older=null;initialized=false;sending=false;actionBusy="";loading=false;drafts.clear();tickets.clear();
    byId("chatPage").hidden=true;byId("chatPage").replaceChildren();
  }
  return {sync,reset};
})();
