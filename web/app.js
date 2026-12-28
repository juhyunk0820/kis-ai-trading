"use strict";
const byId = (id) => document.getElementById(id);
const titles = {
  home: "운용 데스크",
  portfolio: "성과 분석",
  compare: "종목 비교",
  profitCalendar: "손익 캘린더",
  aiPerformance: "AI 성과",
  assets: "보유 자산",
  markets: "시장·후보",
  gurus: "구루 포트폴리오",
  disclosures: "공시 보드",
  calendar: "이벤트 캘린더",
  signals: "시그널",
  recommended: "추천 전략",
  watchlist: "관심종목",
  lab: "전략 만들기",
  library: "전략 보관함",
  strategy: "전략 설정",
  journal: "거래 일지",
  evaluations: "성과 집계",
  judgments: "판단 추적",
  statements: "일별 명세",
  reports: "보고서 보관함",
  evidence: "근거 추적",
  preview: "보고서 미리보기",
  ax: "AX·보고서",
  account: "운영·계좌",
  aiops: "AI 운영",
  notices: "공지사항",
  checks: "운영 점검",
};
const modes = {
  fixture: "검증용 합성 계좌",
  paper: "KIS 모의계좌",
  live: "KIS 실전계좌",
};
const states = {
  planned: "판단 저장",
  pending: "대기",
  intent: "전송 준비",
  submitting: "전송 중",
  accepted: "접수",
  submitted: "접수",
  partial: "부분체결",
  filled: "전량 체결",
  cancelled: "취소",
  rejected: "거절",
  unknown: "최종 상태 확인 필요",
  uncertain: "전송 결과 확인 중",
  sending: "전송 중",
  open: "접수",
};
const labels = {
  KR: "국내",
  US: "미국",
  buy: "매수",
  sell: "매도",
  POINT: "pt",
};
const marketName = (value) => labels[value] || value || "—";
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmt = (value) =>
  value != null && Number.isFinite(Number(value))
    ? new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 3 }).format(value)
    : "—";
const krw = (value) => (value == null ? "—" : fmt(value) + "원");
const percent = (value) =>
  value == null ? "—" : (value > 0 ? "+" : "") + Number(value).toFixed(2) + "%";
const clock = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat("ko-KR", {
        dateStyle: "short",
        timeStyle: "medium",
        timeZone: "Asia/Seoul",
        hour12: false,
      }).format(new Date(value)) + " KST"
    : "확인 전";
const detailButton = (kind, key, title) =>
  '<button class="ref" data-detail="' +
  esc(kind) +
  '" data-key="' +
  esc(key) +
  '" type="button">' +
  esc(title) +
  "</button>";
const go = (key, title) =>
  '<button data-page="' +
  esc(key) +
  '" type="button">' +
  esc(title) +
  "</button>";
const note = (text) => '<p class="meta">' + esc(text) + "</p>";
const gateNotes = {
  reduced: "AI 재량 매수 축소 · 최근 매수 성과가 기준 미달이라 수량을 절반으로 줄였습니다.",
  stopped: "AI 재량 매수 정지 · 주문하지 않고 성과 채점용으로만 기록합니다.",
};
// 주문 분류 (docs/order-classes.md): 자율 = AI·규칙이 정한 주문, 지시 = 오너가 정하거나 확인한 주문.
const classNames = { autonomous: "자율", directed: "지시" };
const classBadge = (c) =>
  c ? '<span class="class-badge ' + esc(c) + '">' + esc(classNames[c] || c) + "</span>" : "";
// 주문 출처: 장전 AI 판단, 채택 전략 이름, AX 대화, 시그널 채택.
const sourceText = (x) =>
  x.origin === "owner_chat" ? "AX" : x.origin === "signal" ? "시그널" :
  x.source === "adopted" ? x.strategyName || "채택 전략" : x.source === "preopen" ? "장전 AI" : "";
const sourcePrefix = (x) => (sourceText(x) ? sourceText(x) + " · " : "");
const proposalBadge = '<span class="class-badge proposal">제안</span>';
const proposalTitles = { alert: "채택 전략 알림", budget: "전략 예산 초과 제안" };
const proposalStates = { pending: "확인 대기", accepted: "확인함 · 지시 주문", dismissed: "거절함" };
const pendingProposals = (s) => (s.candidates || []).filter((c) => c.proposal?.status === "pending");
const limitText = (v, market) =>
  v == null ? "제한 없음" : fmt(v) + (market === "US" ? " USD" : market === "%" ? "%" : "원");
const panel = (title, body, action = "") =>
  '<section class="panel"><div class="panel-head"><h2>' +
  esc(title) +
  "</h2>" +
  action +
  "</div>" +
  body +
  "</section>";
const row = (name, sub, value) =>
  '<div class="row"><div><strong>' +
  esc(name) +
  "</strong>" +
  (sub ? "<small>" + esc(sub) + "</small>" : "") +
  "</div><span>" +
  esc(value) +
  "</span></div>";
const dataRows = (headers, rows) =>
  '<div class="tablewrap"><table><thead><tr>' +
  headers.map((h) => '<th scope="col">' + esc(h) + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows
    .map(
      (cells) =>
        "<tr>" +
        cells.map((cell) => "<td>" + cell + "</td>").join("") +
        "</tr>",
    )
    .join("") +
  "</tbody></table></div>";
const input = (label, name, type, value = "", extra = "") =>
  "<label>" +
  esc(label) +
  '<input name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  esc(value) +
  '" ' +
  extra +
  "></label>";
const form = (name, fields, submit) =>
  '<form class="action-form" data-form="' +
  name +
  '">' +
  fields +
  '<button class="primary">' +
  esc(submit) +
  "</button></form>";
const password = () =>
  input(
    "오너 비밀번호 재확인",
    "password",
    "password",
    "",
    'required autocomplete="off"',
  );
const refList = (sources) =>
  '<div class="refs">' +
  (Array.isArray(sources) ? sources : [])
    .map((item) =>
      detailButton(
        "source",
        typeof item === "string" ? item : item.id,
        typeof item === "string" ? item : item.label + " · " + item.id,
      ),
    )
    .join("") +
  "</div>";
let session = "",
  snapshot = null,
  page = "home",
  epoch = 0,
  ws,
  retry,
  checkpoint,
  timer,
  toastTimer,
  attempts = 0,
  loading = false,
  dirty = false,
  dialogContext = null,
  busy = false;
// A socket open event only confirms TCP. The server answers a valid session
// with "changed". Require a fresh snapshot started after that acknowledgement.
let authenticatedStream = null, verifiedAt = 0, streamRevision = 0, freshnessTimer, handshakeTimer;
const approvalWait = "실시간 연결과 최신 계좌 상태를 확인한 뒤 다시 시도하세요.";
function streamReady() {
  return !!ws && ws === authenticatedStream && ws.readyState === WebSocket.OPEN && navigator.onLine !== false;
}
function deskCanApprove() {
  const age = Date.now() - verifiedAt;
  return !!session && snapshot?.canManageStrategy === true && snapshot.automation?.workerDelayed !== true &&
    streamReady() && verifiedAt > 0 && age >= 0 && age < 60000;
}
function orderChange(type,ctx) {
  return type==="control" ? !["pause","halt"].includes(ctx?.id) :
    ["mandate","autolive","proposal-accept","enable","approve","reconcile"].includes(type);
}
function syncApprovalForm(){
  if(!dialogContext || !byId("detail").open)return;
  const error=byId("dialogError");
  for(const form of byId("dialogBody").querySelectorAll("form[data-form]")){
    if(!orderChange(form.dataset.form,dialogContext))continue;
    const blocked=!deskCanApprove();
    form.querySelector("button").disabled=blocked||busy;
    if(blocked&&!error.textContent)error.textContent=approvalWait;
    else if(!blocked&&error.textContent===approvalWait)error.textContent="";
  }
}
function invalidateApproval(){
  streamRevision++;
  verifiedAt=0;
  clearTimeout(freshnessTimer);
  unified.disconnected();
  syncApprovalForm();
}
function feedback(message, error = false) {
  clearTimeout(toastTimer);
  const f = byId("feedback");
  f.textContent = message;
  f.dataset.error = String(error);
  f.hidden = !message;
  if (!error) toastTimer = setTimeout(() => (f.hidden = true), 4500);
}
async function request(path, body, credential = session, method) {
  if(body!==undefined && !deskCanApprove() &&
      (/^\/api\/strategy\/(KR|US)$/.test(path) ||
       (/^\/api\/signals\/\d+(?:\?|$)/.test(path) && body?.decision==="adopt") ||
       (/^\/api\/strategies\/\d+\/adoption$/.test(path) && !body?.remove)))throw Error(approvalWait);
  const ac = new AbortController(),
    timeout = setTimeout(() => ac.abort(), path.endsWith('/run') && path.startsWith('/api/ai/quality/grants/') ? 3700000 : body && (body.useModel || body.semantic) && /^\/api\/ai\/quality\/(graph|preview)$/.test(path) ? 115000 : path === "/api/ax" || path.endsWith("/confirm") || path.endsWith("/commentary") || path === "/api/report" || /^\/api\/strategy\/(KR|US)\/test$/.test(path) ? 90000 : 25000);
  try {
    const headers = { Accept: "application/json" };
    if (credential) headers.Authorization = "Bearer " + credential;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ac.signal,
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) {
      if(response.status===401 && credential && credential===session)invalidateApproval();
      const e = Error(result.error || "서버 요청 실패");
      e.status = response.status;
      throw e;
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}
const loginKey = "kis-desk-device";
function clearLogin() {
  try { sessionStorage.removeItem(loginKey); } catch {}
  try { localStorage.removeItem(loginKey); } catch {}
}
function savedDevice() {
  try { return sessionStorage.getItem(loginKey) || localStorage.getItem(loginKey); }
  catch { return null; }
}
// Only a browser binding is stored. The second half is HttpOnly and the bearer token stays in memory.
let recovering = null;
async function recoverLogin(id) {
  const device = savedDevice();
  if (!device) return false;
  if (!recovering) {
    const pending = request("/api/browser-session", { device }, "")
      .finally(() => { if(recovering===pending)recovering=null; });
    recovering=pending;
  }
  try {
    const result = await recovering;
    return id === epoch && result.token === session;
  } catch (error) {
    if (error.status === 401) return false;
    throw error;
  }
}
function signOut() {
  if (typeof desktopManager !== "undefined") desktopManager.reset();
  clearLogin();
  epoch++;
  recovering = null;
  authenticatedStream = null;
  verifiedAt = 0;
  streamRevision++;
  clearTimeout(freshnessTimer);
  clearTimeout(handshakeTimer);
  session = "";
  snapshot = null;
  clearDeskState();
  if(typeof tapeView!=="undefined")tapeView.reset();
  performanceScreen?.reset();
  activePerformance = null;
  performanceFocus = null;
  destination = "home";
  journalFilter="";
  for (const id of ["performance","deskEquity","deskIndices","deskFlow"]) byId(id)?.replaceChildren();
  strategyEditor.reset();
  labView.reset();
  signalsView.reset();
  recommendView.reset();
  watchlistView.reset();
  gurusView.reset();
  disclosuresView.reset();
  aiOpsView.reset();
  evaluationView.reset();
  calendarView.reset();
  marketView.reset();
  archiveView.reset();
  byId("archive").hidden = true;
  chatView.reset();
  axDock.reset();
  page = "home";
  dirty = false;
  loading = false;
  busy = false;
  clearTimeout(retry);
  clearTimeout(timer);
  timer = null;
  attempts = 0;
  clearInterval(checkpoint);
  if (ws) ws.close();
  ws=null;
  if (byId("detail").open) byId("detail").close();
  byId("desk").hidden = true;
  byId("tape").hidden = true;
  byId("tape").replaceChildren();
  byId("login").hidden = false;
  byId("status").textContent = "개인 홈 서버";
  byId("stamp").textContent = "";
  byId("link").textContent = "";
  byId("marketIndices").replaceChildren();
  byId("auth").querySelector("button").disabled = false;
  byId("data").replaceChildren();
  byId("actions").replaceChildren();
  byId("dialogBody").replaceChildren();
  dialogContext = null;
}
async function login(path, body) {
  if (busy) return;
  let id=epoch;
  busy = true;
  const restoring = path === "/api/browser-session";
  if (restoring) byId("auth").querySelector("button").disabled = true;
  try {
    const result = await request(path, body, "");
    if(id!==epoch)return;
    if (!result.token) throw Error("세션을 열 수 없습니다.");
    session = result.token;
    let storageFailed = false;
    if (!restoring) {
      clearLogin();
      if (result.device) {
        try { (body.remember ? localStorage : sessionStorage).setItem(loginKey, result.device); }
        catch { storageFailed = true; }
      } else if (body.browser) storageFailed = true;
    }
    id=++epoch;
    byId("password").value = "";
    byId("remember").checked = false;
    byId("login").hidden = true;
    byId("desk").hidden = false;
    byId("tape").hidden = false;
    feedback(storageFailed ? "이 브라우저에서는 로그인을 유지할 수 없습니다. 새로고침하면 다시 로그인하세요." : "", storageFailed);
    navigate("home");
    connect(epoch);
    await refresh();
    if(id!==epoch)return;
    if (snapshot) axDock.start(snapshot);
    if (session) checkpoint = setInterval(refresh, 30000);
  } catch (e) {
    if(id!==epoch)return;
    if (restoring && e.status === 401) clearLogin();
    feedback(restoring && e.status === 401 ? "로그인이 만료됐습니다. 다시 로그인하세요." : e.message, true);
  } finally {
    if(id===epoch){
      if (restoring) byId("auth").querySelector("button").disabled = false;
      busy = false;
      syncApprovalForm();
    }
  }
}
function connect(id) {
  if (id !== epoch || !session) return;
  byId("link").textContent = attempts ? "재접속 중" : "구독 연결 중";
  const current = new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/api/stream",
  );
  ws = current;
  clearTimeout(handshakeTimer);
  handshakeTimer=setTimeout(()=>{
    if(id===epoch&&ws===current&&current!==authenticatedStream)current.close();
  },10000);
  current.onopen = () => {
    if (id !== epoch || current!==ws) return;
    current.send(JSON.stringify({ token: session }));
  };
  current.onmessage = (event) => {
    if (id !== epoch || current!==ws) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "changed") {
      clearTimeout(handshakeTimer);
      authenticatedStream=current;
      attempts = 0;
      byId("link").textContent = "변경 구독 중";
      queueRefresh();
    }
  };
  current.onclose = async (e) => {
    if (id !== epoch || !session || current!==ws) return;
    clearTimeout(handshakeTimer);
    authenticatedStream=null;
    invalidateApproval();
    byId("link").textContent = "재접속 중";
    if (e.code === 1008) {
      try {
        const ok = await recoverLogin(id);
        if (id !== epoch) return;
        if (!ok) {
          signOut();
          feedback("세션이 만료됐습니다. 다시 로그인하세요.", true);
          return;
        }
      } catch { /* Retry after an interrupted deployment. */ }
      if (id !== epoch) return;
    }
    retry = setTimeout(
      () => connect(id),
      Math.min(30000, 1000 * 2 ** Math.min(5, attempts++)),
    );
  };
  current.onerror = () => {
    if(id!==epoch||current!==ws)return;
    authenticatedStream=null;
    invalidateApproval();
  };
}
function queueRefresh() {
  if (!timer)
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, 120);
}
async function refresh() {
  if (!session) return;
  if (loading) {
    dirty = true;
    return;
  }
  loading = true;
  const id = epoch;
  try {
    do {
      dirty = false;
      let stream=authenticatedStream, revision=streamRevision;
      // A restart invalidates the server's in-memory map. Retry reads only, never a trading action.
      const value = await request("/api/snapshot").catch(async error => {
        if (id === epoch && error.status === 401 && await recoverLogin(id) && id===epoch) {
          stream=authenticatedStream;
          revision=streamRevision;
          return request("/api/snapshot");
        }
        throw error;
      });
      if (id !== epoch) return;
      const prev = snapshot;
      if (prev && (prev.mode !== value.mode || prev.canManageStrategy !== value.canManageStrategy)) {
        signOut();
        feedback("계좌 환경이나 접근 권한이 바뀌었습니다. 다시 로그인하세요.",true);
        return;
      }
      snapshot = value;
      if (typeof desktopManager !== "undefined") desktopManager.show(page,value);
      unified.received();
      if(stream && stream===authenticatedStream && revision===streamRevision && streamReady()){
        verifiedAt=Date.now();
        clearTimeout(freshnessTimer);
        freshnessTimer=setTimeout(invalidateApproval,60000);
      } else unified.disconnected();
      syncApprovalForm();
      if (typeof ontologyView !== "undefined") ontologyView.received(value);
      if (ownerPages.has(page) && value.canManageStrategy !== true) navigate("home");
      if (prev?.canManageStrategy !== value.canManageStrategy) drawMenu();
      drawData();
      if (
        !prev ||
        prev.mode !== value.mode ||
        prev.liveEnabled !== value.liveEnabled ||
        prev.halted !== value.halted ||
        prev.autonomousLive !== value.autonomousLive ||
        (prev.navKrw > 0) !== (value.navKrw > 0) ||
        prev.mandate?.version !== value.mandate?.version ||
        prev.running !== value.running
      )
        drawActions();
    } while (dirty && id === epoch);
  } catch (e) {
    if (id === epoch) {
      if (e.status === 401) signOut();
      else invalidateApproval();
      feedback(e.message, true);
    }
  } finally {
    if (id === epoch) loading = false;
  }
}
let deskCore, menuGroups = [], ownerPages = new Set(), ownSection = new Set();
let journalFilter="";
const orderOrigin=o=>o.origin==="owner_chat"?"AX 대화":o.origin==="signal"?"직접 시그널":o.source==="adopted"?"채택 전략":o.source==="preopen"?"장전 AI":"기타";
let performanceScreen, activePerformance=null, performanceFocus=null, destination="home";
const performancePages=["portfolio","compare","profitCalendar"];
const evaluationTabs={judgments:"trace",evaluations:"stats",statements:"nav",aiPerformance:"cohorts"};
const chatTabs={ax:"chat",reports:"reports",evidence:"graph",preview:"preview"};
let deskFocus = null, deskHistory = [];
function clearDeskState(){
  unified.reset();
  deskFocus = null;
  deskHistory = [];
}
function setDeskFocus(next) {
  deskFocus = deskCore.selectFocus(deskFocus, next);
}
function drawMenu() {
  menuGroups = deskCore.integratedTabs(snapshot?.canManageStrategy, snapshot?.mode);
  unified.menu();
}
function openRelated(to,focus) {
  const target = ({statement:"statements",strategyPerformance:"aiPerformance"})[to] || to;
  if (!menuGroups.some(([,keys])=>keys.includes(target))) return;
  const current=snapshot.automation?.markets.find(m=>m.market===focus?.market);
  if(focus?.symbol && current) setDeskFocus({...focus,day:focus.day || current.day});
  else deskFocus=null;
  navigate(target,false,focus);
  if(target==="markets" && focus?.symbol) marketView.show(focus.market,focus.symbol);
  window.scrollTo(0,0);
}
function renderPerformance(s) {
  if(page!=="home" && !performancePages.includes(page)) return;
  if(activePerformance===page) return performanceScreen.sync(s);
  activePerformance=page;
  const options={owner:s.canManageStrategy===true, navigate:openRelated,request};
  if(page==="home") return performanceScreen.home(byId("deskEquity"),s,{...options,focus:{symbol:""}});
  performanceScreen.open({tab:page,focus:performanceFocus,snapshot:s,...options,range:({market,symbol})=>{
    performanceFocus=symbol?{market,symbol}:null;
  }});
}
/** What the owner is looking at, sent with questions from the floating AX panel. */
function screenContext() {
  const symbol = page === "markets" ? marketView.focus() :
    performancePages.includes(page) && performanceFocus?.symbol ? performanceFocus : null;
  return { page: performancePages.includes(page)?"portfolio":page, title: titles[destination], ...(symbol || {}) };
}
function navigate(to, review = false, focus = null) {
  if(to==="notices") return details("notices");
  if(review && to==="evaluations") to="statements";
  if (!Object.hasOwn(titles, to) || (ownerPages.has(to) && snapshot?.canManageStrategy !== true)) return;
  if (snapshot && !menuGroups.some(([,keys])=>keys.includes(to))) return;
  destination=to;
  const group=menuGroups.find(([,keys])=>keys.includes(to));
  if(Object.hasOwn(chatTabs,to)) to="ax";
  if(Object.hasOwn(evaluationTabs,to)) to="evaluations";
  if(performancePages.includes(to)){
    const selection=focus?.symbol?focus:deskFocus;
    performanceFocus=selection?.symbol?{market:selection.market,symbol:selection.symbol}:
      performancePages.includes(page)?null:{symbol:""};
    deskFocus=null;
  }
  if(activePerformance) {
    performanceScreen.leave();
    activePerformance=null;
  }
  if (page === "markets" && to !== page) marketView.leave();
  if (page === "home" && to !== page) {
    for (const id of ["deskFlow","deskHoldings","deskRecent"]) byId(id).replaceChildren();
  }
  if (page === "ax" && to !== page) graphView.leave();
  if (page === "evaluations" && to !== page) evaluationView.reset();
  if (page !== "journal" && to === "journal")journalFilter="";
  page = to;
  byId("desk").dataset.page=destination;
  byId("deskOverview").hidden=page!=="home";
  byId("deskIndices").hidden=page!=="home" && page!=="markets";
  byId("performance").hidden=!performancePages.includes(page);
  unified.pageChanged();
  byId("marketStrip").hidden = page !== "markets";
  byId("archive").hidden = page !== "ax";
  byId("chatPage").hidden = page !== "ax";
  axDock.page(page);
  byId("heading").textContent = group?.[0] || titles[page];
  drawMenu();
  byId("strategy").hidden = page !== "strategy";
  byId("lab").hidden = page !== "lab" && page !== "library";
  byId("signals").hidden = page !== "signals";
  byId("recommended").hidden = page !== "recommended";
  byId("watchlist").hidden = page !== "watchlist";
  byId("gurus").hidden = page !== "gurus";
  byId("disclosures").hidden = page !== "disclosures";
  byId("calendar").hidden = page !== "calendar";
  byId("aiops").hidden = page !== "aiops";
  byId("evaluations").hidden = page !== "evaluations";
  byId("data").hidden = ownSection.has(page);
  byId("actions").hidden = ownSection.has(page);
  desktopManager.show(page,snapshot);
  if (page === "strategy") strategyEditor.open(deskFocus?.market);
  if (page === "lab" || page === "library") void labView.open(page);
  if (page === "signals") signalsView.open();
  if (page === "recommended") recommendView.open();
  if (page === "watchlist") watchlistView.open();
  if (page === "gurus") gurusView.open();
  if (page === "disclosures") disclosuresView.open();
  if (page === "calendar") calendarView.open();
  if (page === "aiops") aiOpsView.open();
  if (page === "evaluations") {
    if(destination==="statements" && focus?.day) evaluationView.openReview(focus.day);
    else evaluationView.openTab(evaluationTabs[destination]);
  }
  if (page === "ax") chatView.selectTab(chatTabs[destination]);
  drawData();
  drawActions();
}
function chart(points, key, format) {
  const usable = points.map((p) => p[key]);
  const valid = usable.filter(Number.isFinite);
  if (valid.length < 2)
    return note("비교할 평가 이력 두 건 이상이 필요합니다.");
  const min = Math.min(...valid),
    max = Math.max(...valid),
    groups = [];
  let group = [];
  usable.forEach((v, i) => {
    if (!Number.isFinite(v)) {
      if (group.length) groups.push(group);
      group = [];
      return;
    }
    group.push(
      (3 + (i * 634) / Math.max(1, points.length - 1)).toFixed(2) +
        "," +
        (max === min ? 68 : 119 - ((v - min) / (max - min)) * 108).toFixed(2),
    );
  });
  if (group.length) groups.push(group);
  return (
    '<svg class="curve" viewBox="0 0 640 126" preserveAspectRatio="none" role="img" aria-label="' +
    esc("최저 " + format(min) + " · 최고 " + format(max)) +
    '">' +
    [14, 65, 118]
      .map((y) => '<line x1="0" x2="640" y1="' + y + '" y2="' + y + '"/>')
      .join("") +
    groups.map((g) => '<polyline points="' + g.join(" ") + '"/>').join("") +
    '</svg><div class="split meta"><span>' +
    esc(clock(points[0].at).split(" KST")[0]) +
    "</span><span>" +
    esc(format(valid.at(-1))) +
    "</span></div>"
  );
}
let assetCurrency="KRW";
function allocationContent(s,compact) {
  const allocation=s.assetAllocation;
  if(!allocation) {
    return note("자산 비중 자료를 기다리고 있습니다.")+
      (s.holdings||[]).slice(0,compact?5:undefined).map(h=>row(h.name,h.symbol,fmt(h.quantity)+"주")).join("");
  }
  const groups=allocation.groups, switchCurrency=compact && groups.length>1;
  const active=groups.find(g=>g.currency===assetCurrency) || groups[0];
  const selector=switchCurrency?'<div class="allocation-currencies" role="group" aria-label="자산 표시 통화">'+groups.map(g=>
    '<button type="button" data-asset-currency="'+esc(g.currency)+'" aria-pressed="'+(g===active)+'">'+esc(g.currency)+'</button>').join("")+'</div>':"";
  const renderGroup=g=>{
    const stocksById=new Map(g.items.filter(i=>i.kind==="stock").map(i=>[i.id,i]));
    const name=r=>{
      const item=stocksById.get(r.id);
      if(!item?.market || !item.symbol)return esc(r.label);
      return '<button type="button" class="ds-symbol" title="종목 성과 분석" data-asset-market="'+esc(item.market)+'" data-asset-symbol="'+esc(item.symbol)+'">'+esc(r.label)+' ›</button>';
    };
    const v=assetDisplay.groupView(g,compact),stocks=g.items.filter(i=>i.kind==="stock").length;
    const ring=v.svg?'<div class="allocation-ring" role="img" aria-label="'+esc(g.label+'에서 예수금 비중 '+v.cashWeight)+'">'+
      v.svg+'<div class="allocation-ring-label" aria-hidden="true"><small>예수금</small><strong>'+esc(v.cashWeight)+'</strong></div></div>':"";
    const table=v.rows.length?'<table class="allocation-table"><thead><tr><th scope="col">자산 · 수량</th><th scope="col">평가액</th><th scope="col">비중</th></tr></thead><tbody>'+
      v.rows.map(r=>'<tr><th scope="row"><div class="allocation-key"><svg width="9" height="9" aria-hidden="true" viewBox="0 0 9 9"><circle cx="4.5" cy="4.5" r="4" fill="'+r.color+'"/></svg><span>'+
        name(r)+(r.detail?'<small>'+esc(r.detail)+'</small>':'')+'</span></div></th><td>'+esc(r.value)+'</td><td>'+esc(r.weight)+'</td></tr>').join("")+'</tbody></table>':"";
    return '<section class="allocation-group"><div class="allocation-summary"><div><h3>'+esc(g.label)+'</h3><p>'+
      esc(compact && stocks>5 ? '평가액 상위 5종목 · 전체 '+stocks+'종목' : '보유 '+stocks+'종목')+'</p></div><div class="allocation-total"><small>합계</small><strong>'+
      esc(v.total)+'</strong></div></div>'+(v.status?'<p class="allocation-status">'+esc(v.status)+'</p>':'')+
      '<div class="allocation-values'+(ring?' has-ring':'')+'">'+ring+table+'</div></section>';
  };
  return '<div class="allocation">'+selector+(switchCurrency?[active]:groups).map(renderGroup).join("")+
    (allocation.notice?'<p class="allocation-note">'+esc(allocation.notice)+'</p>':'')+'</div>';
}
const orderName = (o) => (o.name ? o.name + " · " + o.symbol : o.symbol);
function recentOrders(s, n) {
  const list = (s.orders || []).slice(0, n);
  if(!list.length) return note("접수된 주문이 없습니다.");
  return list.map(o=>{
    const state=deskCore.execution(o);
    const filled=Number.isFinite(o.filled) && state.status!=="결과 미확인" ? fmt(o.filled) : "미확인";
    const price=Number.isFinite(o.price) ? fmt(o.price) + (o.market==="US"?" USD":"원") : "가격 미확인";
    return '<button type="button" class="ds-recent" aria-pressed="'+(page==="journal" && deskFocus?.orderId===o.id)+'" data-desk="record:'+esc(o.id)+'"><span>'+
      '<strong>'+esc(o.name||o.symbol)+' <small class="'+(o.side==="buy"?"up":"down")+'">'+esc(labels[o.side]||o.side)+'</small></strong>'+
      '<small>'+esc((o.orderClass==="autonomous"?"자율 · ":"지시 · ")+sourcePrefix(o)+(o.tradingDate||""))+'</small></span>'+
      '<span><strong>'+esc(filled+" / "+fmt(o.quantity)+"주")+'</strong><small>'+esc(price)+'</small></span>'+
      '<b class="ds-'+state.tone+'">'+esc(state.status)+'</b><span aria-hidden="true">›</span></button>';
  }).join("");
}
function home(s) {
  unified.put("deskIndices",tapeView.indices(s.tape));
  unified.put("deskHoldings",panel("보유 자산",allocationContent(s,true),go("assets","전체 보기 ›")));
  unified.put("deskRecent",panel("최근 주문",recentOrders(s,4),go("journal","거래 일지 ›")));
  return (
    panel(
      "운용 상태",
      (s.halted ? row("비상 정지", "모든 신규 주문", "정지 중") : "") +
        row("자율 주문", "장전 AI · 자동 채택 전략", s.running ? "허용" : "일시중지") +
        row("장전 후보", "국내·미국", s.candidates.length + "건") +
        (pendingProposals(s).length ? row("자율 주문 제안", "오너 확인 대기", pendingProposals(s).length + "건") : "") +
        row("최근 평가서", "", s.reports[0]?.title || "발행 대기"),
      go("account", "계좌 관리"),
    ) +
    (s.mode === "paper" && s.canManageStrategy && s.automation?.usBuyingPower
      ? panel("미국 구매력 상세",buyingPowerPanel(s.automation.usBuyingPower)) : "") +
    (typeof ontologyView === "undefined" ? "" : ontologyView.home(s))
  );
}
function portfolio(s) {
  const valid = s.history.filter((p) => p.returnPct != null).length >= 2;
  const hist = s.history.map((p) => ({
    ...p,
    returnPct:
      p.returnPct ??
      (s.mode === "fixture" && s.history[0]?.valueKrw > 0 && p.valueKrw != null
        ? (p.valueKrw / s.history[0].valueKrw - 1) * 100
        : null),
  }));
  const has = valid || hist.filter((p) => p.returnPct != null).length >= 2;
  return (
    '<div class="grid">' +
    panel(
      "기간 수익률",
      '<div class="metric">' +
        esc(percent(s.returnPct)) +
        "</div>" +
        (has
          ? chart(hist, "returnPct", percent)
          : note("입출금과 평가 기록이 확인되면 수익률을 표시합니다.")),
    ) +
    panel(
      "증권사 순자산 이력",
      '<div class="metric">' +
        esc(krw(s.navKrw)) +
        "</div>" +
        chart(s.history, "valueKrw", krw),
    ) +
    "</div>" +
    (s.accountDetails?.cash || s.accountDetails?.overseasSecuritiesKrw != null
      ? panel(
          "확인된 계좌 잔액",
          row("원화 현금", "", krw(s.accountDetails.cash?.KRW)) +
            row(
              "달러 현금",
              "",
              s.accountDetails.cash?.USD == null
                ? "—"
                : fmt(s.accountDetails.cash.USD) + " USD",
            ) +
            row(
              "해외 유가증권",
              "원화 평가",
              krw(s.accountDetails.overseasSecuritiesKrw),
            ),
        )
      : "") +
    panel(
      "보유 종목과 비중",
      s.holdings.length
        ? dataRows(
            ["종목", "시장", "수량", "평가액", "비중"],
            s.holdings.map((h) => [
              detailButton("holding", h.market + "/" + h.symbol, h.name),
              esc(marketName(h.market)),
              esc(fmt(h.quantity)) + "주",
              esc(krw(h.valueKrw)),
              esc(fmt(h.weightPct)) + "%",
            ]),
          ) + row("현금", "원화 환산", krw(s.cashKrw))
        : note("조회된 보유 종목이 없습니다."),
    ) +
    note(s.valuationNote || "")
  );
}
function journal(s) {
  if(journalFilter && !s.orders.some(o=>orderOrigin(o)===journalFilter))journalFilter="";
  const orders=s.orders.filter(o=>!journalFilter || orderOrigin(o)===journalFilter);
  const filter='<div class="ds-tabs" role="group" aria-label="주문 출처">'+
    ["",...new Set(s.orders.map(orderOrigin))].map(value=>'<button type="button" data-journal-filter="'+esc(value)+
      '" aria-pressed="'+(journalFilter===value)+'" class="'+(journalFilter===value?"selected":"")+'">'+esc(value||"전체")+'</button>').join("")+"</div>";
  return (
    panel("거래 일지",filter+'<div class="ds-orders">'+recentOrders({orders},orders.length)+'</div>',
      s.canManageStrategy ? go("judgments","판단 추적") : "")+
    '<details id="deskOrderTable"'+(byId("deskOrderTable")?.open?" open":"")+'><summary>전체 주문 기록 및 체결·대사 일지</summary>'+
    panel(
      "주문 기록",
      s.orders.length
        ? dataRows(
            ["종목", "구분", "주문 / 체결", "상태", "상세"],
            s.orders.map((o) => [
              esc(o.symbol),
              classBadge(o.orderClass) + esc(sourcePrefix(o) + marketName(o.side)),
              esc(fmt(o.quantity) + " / " + (deskCore.execution(o).status==="결과 미확인" ? "미확인" : fmt(o.filled))),
              esc(deskCore.execution(o).status),
              unified.orderSelect(o),
            ]),
          )
        : note("계좌의 주문이 없습니다."),
      s.canManageStrategy === true ? go("evaluations", "AI 판단 평가") : "",
    ) +
    panel(
      "체결·대사 일지",
      s.journal?.length
        ? s.journal.map((j) => row(j.event, j.detail, clock(j.asOf))).join("")
        : note("기록된 체결 이벤트가 없습니다."),
    )+"</details>"
  );
}
function reports(s) {
  const schedule = (s.dailySchedule || []).map((slot) =>
    row(slot.title, "한국 거래일 · KST", slot.time),
  ).join("");
  const delays = (s.reportDelays || []).map((d) =>
    row((s.dailySchedule || []).find((slot) => slot.kind === d.kind)?.title || "보고서", d.day, d.message),
  ).join("");
  const enabled = s.scheduledReportsEnabled !== false;
  const state = row("자동 발행", "", enabled ? "활성" : "중지");
  return panel("정기 발행 일정", state + (enabled ? schedule + delays : ""),
    s.canManageStrategy ? detailButton("report-settings", "", "보고서 발행 설정") : "");
}
function account(s) {
  const status = (id, label) => {
    const record = s.state?.find((item) => item.key === id);
    return row(label, record ? clock(record.updatedAt) : "", record?.value?.message || "기록 대기");
  };
  return (
    '<div class="grid">' +
    panel(
      "계좌 연결",
      row("선택 환경", "", modes[s.mode]) +
        row("KIS API 키", "", s.ready ? "등록됨" : "등록 대기") +
        row("최근 계좌 조회", "", s.asOf ? clock(s.asOf) : "조회 대기") +
        row("OpenAI API 키", "", s.axReady ? "등록됨" : "등록 대기") +
        row("자율 주문", "장전 AI · 자동 채택 전략", s.running ? "허용" : "일시중지") +
        row("비상 정지", "모든 신규 주문", s.halted ? "정지 중" : "해제") +
        (s.mode === "live" ? row("실전 자율 운용", "건별 승인 없이 위임 한도 안에서", s.autonomousLive ? "켜짐" : "꺼짐") : "") +
        status("trading-KR", "국내 판단·주문 최근 상태") +
        status("trading-US", "미국 판단·주문 최근 상태") +
        status("report-model", "보고서 작업 최근 상태"),
    ) +
    panel(
      "예약 및 워커",
      row(
        "추가 일반 평가서",
        "한국 시간",
        (s.reportTimes || []).join(", ") || "추가 예약 없음",
      ) +
        row("AX로 만든 보고서 일정", "AX 대화에서 추가·삭제", (s.reportPlans || []).map((p) => p.text).join(" / ") || "없음") +
        (s.state || [])
          .filter((x) => x.key !== "fixture-seeded")
          .slice(0, 12)
          .map((x) =>
            row(
              x.key,
              clock(x.updatedAt),
              typeof x.value === "object"
                ? JSON.stringify(x.value).slice(0, 200)
                : String(x.value),
            ),
          )
          .join(""),
    ) +
    "</div>"
  );
}
function drawData() {
  const version = snapshot?.release?.version;
  byId("notices").hidden = !version;
  byId("deskVersion").textContent = version ? "v" + version : "";
  if (!snapshot) {
    byId("data").innerHTML = note("홈 서버에서 계좌 상태를 조회하고 있습니다.");
    return;
  }
  const s = snapshot;
  byId("status").textContent = modes[s.mode];
  byId("stamp").textContent = "평가 기준 " + clock(s.asOf);
  tapeView.draw(byId("tape"), s.tape);
  unified.draw(s);
  renderPerformance(s);
  if (ownSection.has(page)) {
    byId("data").replaceChildren();
    return;
  }
  if (page === "markets") {
    unified.put("deskIndices",tapeView.indices(s.tape));
    tapeView.renderSection(byId("marketIndices"), s.tape);
    marketView.draw(byId("data"), s);
    return;
  }
  const views = { home, assets:s=>panel("자산 구성",allocationContent(s,false),go("portfolio","전체 성과 분석"))+
    '<details id="accountHistory"'+(byId("accountHistory")?.open?" open":"")+'><summary>증권사 원본 이력 · 잔액 및 보유 종목</summary>'+portfolio(s)+'</details>', journal, ax: reports, account };
  const powerTable = byId("usPowerDetails")?.querySelector(".tablewrap");
  const powerScroll = powerTable && [powerTable.scrollLeft, powerTable.scrollTop];
  const listScroll=byId("data").querySelector(".ds-orders")?.scrollTop;
  const body=
    (s.ready
      ? ""
      : '<p class="status-note">계좌 연결 대기 · 홈 서버의 자격 등록을 확인하세요.</p>') +
    views[page](s);
  if(byId("data").innerHTML!==body)byId("data").innerHTML=body;
  if(listScroll)byId("data").querySelector(".ds-orders")?.scrollTo(0,listScroll);
  if (powerScroll) byId("usPowerDetails")?.querySelector(".tablewrap")?.scrollTo(...powerScroll);
  if (page === "ax") chatView.sync(s);
}
function drawActions() {
  const s = snapshot;
  let html = "";
  if (s && page === "ax") {
    html = panel("평가서 생성", form("report", "", "지금 평가서 생성"));
  }
  if (s?.canManageStrategy === true && page === "account") {
    html =
      '<div class="grid">' +
      panel(
        "주문 제어",
        note("자율 주문 일시중지는 장전 AI와 채택 전략의 자율 주문을 막습니다. 비상 정지는 지시 주문을 포함한 모든 신규 주문을 막습니다. 접수된 주문의 체결 대사는 계속합니다.") +
          '<div class="controls">' +
          (s.halted ? note("비상 정지 해제 후 자율 주문을 별도로 재개하세요.") : detailButton(
            "control",
            s.running ? "pause" : "resume",
            s.running ? "자율 주문 일시중지" : "자율 주문 재개",
          )) +
          detailButton("control", s.halted ? "unhalt" : "halt", s.halted ? "비상 정지 해제" : "비상 정지") +
          "</div>",
      ) +
      (s.mandate
        ? panel(
            "운용 위임 한도",
            note("자율 주문은 건별 승인 없이 이 한도 안에서만 나갑니다. 넘는 주문은 제안으로 남습니다.") +
            (!(s.navKrw > 0) ? note("증권사 순자산 미확인 · 종목 비중이나 하루 손실 한도를 설정하면 순자산 확인 전까지 자율 매수를 보류합니다.") : "") +
              row("위임 시장", "", (s.mandate.markets || []).map(marketName).join(" · ") || "없음") +
              row("1건 최대", "국내 · 미국", limitText(s.mandate.orderMax.KR, "KR") + " · " + limitText(s.mandate.orderMax.US, "US")) +
              row("하루 매수 최대", "국내 · 미국", limitText(s.mandate.dailyBuyMax.KR, "KR") + " · " + limitText(s.mandate.dailyBuyMax.US, "US")) +
              row("종목당 최대 비중", "매수 후 순자산 대비", limitText(s.mandate.maxWeightPct, "%")) +
              row("하루 손실 한도", "도달하면 그날 자율 매수 중지", s.mandate.dailyLossPct == null ? "제한 없음" : "-" + fmt(s.mandate.dailyLossPct) + "%") +
              (s.mode === "live"
                ? row("실전 자율 운용", "", s.autonomousLive ? "켜짐" : "꺼짐 · 자율 주문도 건별 승인")
                : ""),
            s.canManageStrategy
              ? detailButton("mandate", "", "한도 수정") +
                  (s.mode === "live" && s.liveEnabled
                    ? detailButton("autolive", s.autonomousLive ? "off" : "on", s.autonomousLive ? "실전 자율 운용 끄기" : "실전 자율 운용 켜기")
                    : "")
              : "",
          )
        : "") +
      (pendingProposals(s).length
        ? panel(
            "자율 주문 제안",
            pendingProposals(s)
              .map((c) =>
                row(
                  c.name + " " + marketName(c.side) + " " + fmt(c.quantity) + "주",
                  c.proposal.reason,
                  c.tradingDate,
                ) + detailButton("candidate", c.id, "검토"),
              )
              .join(""),
          )
        : "") +
      panel(
        "추가 일반 평가서 예약",
        form(
          "times",
          input(
            "발행 시각 (KST, 쉼표 구분)",
            "times",
            "text",
            (s.reportTimes || []).join(", "),
            'placeholder="예: 16:10"',
          ),
          "예약 저장",
        ),
      ) +
      "</div>";
    if (s.mode === "paper" && s.canManageStrategy === true)
      html += panel(
        "입출금·비용 확인",
        note("AI 판단 평가에서 일별 입출금과 수수료, 세금을 증권사 명세와 대조해 계좌 성과를 확인하세요.") +
          '<button type="button" data-nav-review>일별 명세 확인</button>',
      );
    if (s.mode === "live")
      html += panel(
        "입출금 순액 확인",
        note(
          "직전 평가 이후 해당 날짜 평가까지 외부 입출금의 합계를 원화로 입력하세요. 입금은 양수, 출금은 음수입니다.",
        ) +
          form(
            "cashflow",
            input("평가일 (KST)", "day", "date", "", "required") +
              input(
                "확인된 순액 (원)",
                "netKrw",
                "number",
                "",
                'required step="any"',
              ),
            "입출금 확인 저장",
          ),
      );
    if (s.mode === "live")
      html += panel(
        "실전 거래 권한",
        s.liveEnabled
          ? note("실전 활성화됨 · 시장 후보별 승인 상태를 확인하세요.")
          : detailButton("enable", "", "실전 활성화 검토"),
      );
  }
  byId("actions").innerHTML = html;

}
function dialog(title, markup, ctx) {
  dialogContext = ctx;
  byId("dialogTitle").textContent = title;
  byId("dialogBody").innerHTML = markup;
  byId("dialogError").textContent = "";
  if (!byId("detail").open) byId("detail").showModal();
  syncApprovalForm();
}
function releaseNotes(release) {
  if (!release?.notices?.length) return note("등록된 업데이트 내역이 없습니다.");
  return [...release.notices]
    .sort((a, b) => b.version.localeCompare(a.version, "en", {numeric:true}))
    .map(({version, date, title, changes, tags, changeTags, summary}) => {
      const current = version === release.version;
      const [, minor, patch] = version.split(".").map(Number);
      const type = tags?.length ? esc(tags.join(" · ")) : patch ? "Patch · 개선 및 수정" : minor ? "Minor · 기능 추가" : "Major · 주요 변경";
      return '<details class="release-entry"' + (current ? ' open' : '') + '><summary>' +
        '<span class="release-heading"><strong>v' + esc(version) + '</strong>' +
        (current ? '<span class="release-current">현재 버전</span>' : '') +
        '<span>' + type + '</span><time datetime="' + esc(date) + '">' + esc(date) + '</time></span>' +
        '<span class="release-title">' + esc(title) + '</span></summary>' +
        (summary ? note(summary) : "") +
        '<ul>' + changes.map((line,i) => '<li>' + (changeTags?.[i] ? '<b class="release-tag">[' + esc(changeTags[i]) + ']</b>' : '') + esc(line) + '</li>').join("") + '</ul></details>';
    }).join("");
}
function details(kind, id) {
  const s = snapshot;
  if (!s) return;
  if (kind === "notices") return dialog("공지사항", releaseNotes(s.release), {kind});
  if (kind === "report-settings") {
    const ctx = {kind};
    dialog("보고서 발행 설정", note("설정을 불러오는 중…"), ctx);
    void request("/api/report-settings").then(policy=>{
      if (dialogContext !== ctx) return;
      ctx.policy = policy;
      const fields = policy.formats.map(({kind,title})=>"<label>"+esc(title)+
        '<textarea name="'+esc(kind)+'" rows="3" maxlength="'+esc(policy.maxLength)+
        '" placeholder="기본 양식">'+esc(policy.prompts[kind] ?? "")+"</textarea></label>").join("");
      dialog("보고서 발행 설정", form("report-settings",
        '<label>정기 발행 상태<select name="enabled"><option value="on"'+(policy.enabled?" selected":"")+
        '>활성</option><option value="off"'+(!policy.enabled?" selected":"")+'>중지</option></select></label>'+
        note("중지 중 지난 예약은 건너뜁니다. 수동 생성과 AX 요청은 계속 사용할 수 있습니다.")+
        note("프롬프트로 AI 해설의 제목, 구성, 길이를 정할 수 있습니다. 비워 두면 기본 양식을 사용합니다.")+
        fields, "설정 저장"), ctx);
    }).catch(e=>{if (dialogContext === ctx) byId("dialogError").textContent = e.message;});
    return;
  }
  if (kind === "report") return archiveView.detail("reports", id);
  const all = {
    holding: s.holdings,
    order: s.orders,
    candidate: s.candidates,
    report: s.reports,
    news: s.news || [],
    event: s.journal || [],
  };
  if (kind === "source") {
    if (/^SBH-[a-f0-9]{12,64}$/.test(id)) {
      const ctx = {kind, id};
      dialog("SBHNews 기사", note("기사 원문을 조회하고 있습니다."), ctx);
      void request("/api/news/" + encodeURIComponent(id)).then(a => {
        if (dialogContext !== ctx) return;
        dialog(a.title, note("SBHNews · " + clock(a.asOf)) + "<p>" + esc(a.summary) + "</p>" +
          '<a target="_blank" rel="noopener noreferrer" href="' + esc(a.url) + '">기사 원문</a> · ' +
          '<a target="_blank" rel="noopener noreferrer" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>' +
          note("수집 당시 RSS 제목 및 요약 발췌"), ctx);
      }).catch(e => { if (dialogContext === ctx) byId("dialogError").textContent = e.message; });
      return;
    }
    if (id === "portfolio") {
      dialog(
        "포트폴리오 평가",
        row("현재 조회 기준", clock(s.asOf), krw(s.navKrw)) +
          row("기간 수익률", s.valuationNote, percent(s.returnPct)) +
          row("현금", "원화 환산", krw(s.cashKrw)),
        { kind, id },
      );
      return;
    }
    const journalEntry = all.event.find(
      (j) => "J-" + j.id === id || j.eventKey === id,
    );
    if (journalEntry) return details("event", journalEntry.id);
    for (const [type, records] of Object.entries(all)) {
      const obj = records.find((x) => String(x.id ?? x.symbol) === String(id));
      if (obj)
        return details(
          type,
          type === "holding" ? obj.market + "/" + obj.symbol : obj.id,
        );
    }
    if (String(id).startsWith("R-")) return archiveView.detail("reports", id);
    if (/^[a-z]+:[A-Za-z0-9._:-]+$/.test(String(id)) && s.canManageStrategy) return void lineageView.open(String(id));
    if (/^T-\d+$/.test(String(id))) {
      dialog("도구 근거 · " + id, note("이 답변에 사용한 조회 도구와 결과는 운영 관리 › AI 운영 › 트레이스에서 이 대화 기록을 열어 확인하세요.") +
        note("답변에 적힌 ref(예: order:O-017)를 누르면 그 기록을 바로 엽니다."), { kind, id });
      return;
    }
    dialog(
      "근거 식별자",
      row("자료 ID", "현재 조회 범위 밖에 있는 원본 기록", id),
      { kind, id },
    );
    return;
  }
  if (kind === "control") {
    const controlText = {
      pause: ["자율 주문 일시중지", "장전 AI와 채택 전략의 자율 주문을 멈춥니다. AX에서 승인한 주문, 직접 채택한 시그널, 확인한 제안은 계속 전송될 수 있습니다."],
      resume: ["자율 주문 재개", "장전 판단과 자율 주문을 다시 허용합니다."],
      halt: ["비상 정지", "신규 주문을 멈추고 기존 예약과 주문 카드를 만료시킵니다. 이미 전송한 주문은 계속 대사합니다."],
      unhalt: ["비상 정지 해제", "지시 주문을 다시 받습니다. 자율 주문은 별도로 재개하세요."],
    }[id];
    if (!controlText) return;
    dialog(
      controlText[0],
      row("계좌 환경", "", modes[s.mode]) +
        form("control", note(controlText[1]) + (s.mode === "live" && ["resume","unhalt"].includes(id) ? password() : ""), "변경 확인"),
      { kind, id, expectedVersion:s.settingsVersion },
    );
    return;
  }
  if (kind === "mandate" && s.mandate) {
    const m = s.mandate;
    const amount = (label, name, value, step) =>
      input(label, name, "number", value ?? "", 'min="0" step="' + step + '" placeholder="비우면 제한 없음"');
    const market = (code) =>
      '<label><input type="checkbox" name="market' + code + '"' + (m.markets.includes(code) ? " checked" : "") + "> " +
      esc(marketName(code)) + "</label>";
    dialog(
      "운용 위임 한도",
      form(
        "mandate",
        note("장전 AI와 채택 전략의 자율 주문이 건별 승인 없이 나갈 수 있는 범위입니다. 빈칸은 제한 없음입니다." +
          (!(s.navKrw > 0) ? " 증권사 순자산을 확인할 수 없어 비중이나 손실 한도를 설정하면 자율 매수를 보류합니다." : "") +
          (s.mode === "live" ? " 실전 자율 운용 중에는 위임 시장의 금액 한도와 하루 손실 한도를 비울 수 없습니다." : "")) +
          '<div class="checks">' + market("KR") + market("US") + "</div>" +
          '<div class="split-fields">' +
          amount("국내 1건 최대 (원)", "krOrderMax", m.orderMax.KR, "1") +
          amount("국내 하루 매수 최대 (원)", "krDailyBuyMax", m.dailyBuyMax.KR, "1") +
          amount("미국 1건 최대 (USD)", "usOrderMax", m.orderMax.US, "0.01") +
          amount("미국 하루 매수 최대 (USD)", "usDailyBuyMax", m.dailyBuyMax.US, "0.01") +
          amount("종목당 최대 비중 (%)", "maxWeightPct", m.maxWeightPct, "0.1") +
          amount("하루 손실 한도 (%)", "dailyLossPct", m.dailyLossPct, "0.1") +
          "</div>" +
          (s.mode === "live" ? password() : ""),
        "한도 저장",
      ),
      { kind, id, version: m.version },
    );
    return;
  }
  if (kind === "autolive" && s.mode === "live") {
    const on = id === "on";
    dialog(
      on ? "실전 자율 운용 켜기" : "실전 자율 운용 끄기",
      form(
        "autolive",
        note(on
          ? "켜면 장전 AI와 채택 전략의 실전 자율 주문이 위임 한도 안에서 건별 승인 없이 전송될 수 있습니다. 한도를 넘는 주문은 제안으로 남습니다."
          : "끄면 실전 자율 주문은 다시 건별 비밀번호 승인을 받아야 나갑니다.") +
          password(),
        on ? "켜기 확인" : "끄기 확인",
      ),
      { kind, id },
    );
    return;
  }
  if (kind === "enable" && s.mode === "live" && !s.liveEnabled) {
    dialog(
      "실전 거래 활성화",
      form(
        "enable",
        note("활성화 후 승인한 후보가 실제 자금으로 주문될 수 있습니다.") +
          password(),
        "실전 거래 활성화 확인",
      ),
      { kind, id },
    );
    return;
  }
  const rec = all[kind]?.find(
    (x) =>
      String(kind === "holding" ? x.market + "/" + x.symbol : x.id) ===
      String(id),
  );
  if (!rec) return;
  if (kind === "holding")
    dialog(
      rec.name,
      row("종목", marketName(rec.market), rec.symbol) +
        row("수량", "", fmt(rec.quantity) + "주") +
        row("평가액", "", krw(rec.valueKrw)) +
        row("비중", "", fmt(rec.weightPct) + "%"),
      { kind, id },
    );
  if (kind === "order") {
    let html =
      row("주문 ID", (rec.origin === "owner_chat" ? "AX 오너 · " : "") + rec.symbol, rec.id) +
      row(
        marketName(rec.side),
        "지정가",
        fmt(rec.price) + " " + (rec.market === "US" ? "USD" : "KRW"),
      ) +
      row(
        "주문 / 체결",
        states[rec.status] || rec.status,
        fmt(rec.quantity) + " / " + fmt(rec.filled) + "주",
      ) +
      (rec.side === "sell"
        ? row(
            "비용 전 실현손익",
            "계좌 통화",
            rec.realizedGross == null
              ? "—"
              : fmt(rec.realizedGross) +
                  " " +
                  (rec.market === "US" ? "USD" : "KRW"),
          )
        : "") +
      (s.journal || [])
        .filter((j) => j.orderId === rec.id)
        .map((j) => row(j.event, j.detail, clock(j.asOf)))
        .join("");
    const review = deskCore.receiptReview(s, rec);
    if (review) html += note(review.hint);
    if (review?.canLink)
      html += form(
        "reconcile",
        input("KIS 원주문번호", "brokerId", "text", "", "required") +
          password(),
        "주문 대조 요청",
      );
    if (s.canManageStrategy) html += lineageView.section("order:" + rec.id);
    dialog(rec.symbol + " 주문 상세", html, { kind, id });
    void lineageView.fill();
  }
  if (kind === "candidate") {
    let html =
      row(
        "종목 · 시장",
        rec.name,
        marketName(rec.market) + " · " + rec.symbol,
      ) +
      row("거래일", marketName(rec.side), rec.tradingDate) +
      row("주문 구분", rec.orderClass === "autonomous" ? (rec.source === "adopted" ? "채택 전략이 정한 주문 · 위임 한도 안에서 전송" : "AI가 정한 주문 · 위임 한도 안에서 전송") : "오너가 정했거나 확인한 주문", classNames[rec.orderClass] || "—") +
      (rec.proposal
        ? row(proposalTitles[rec.proposal.code] || "자율 주문 제안", rec.proposal.reason, proposalStates[rec.proposal.status] || rec.proposal.status)
        : "") +
      (rec.strategyVersion == null ? "" : row("적용 전략", marketName(rec.market), "v" + rec.strategyVersion)) +
      row("수량", "", fmt(rec.quantity) + "주") +
      row(
        "지정가",
        "",
        fmt(rec.price) + " " + (rec.market === "US" ? "USD" : "KRW"),
      ) +
      (rec.price == null ? "" : row("주문금액", "수수료 전", fmt(rec.price * rec.quantity) + " " + (rec.market === "US" ? "USD" : "KRW"))) +
      "<p>" +
      esc(rec.reason) +
      "</p>" +
      (rec.feedbackNote ? note("반영한 피드백 · " + rec.feedbackNote) : "") +
      (gateNotes[rec.aiGate] ? note(gateNotes[rec.aiGate]) : "") +
      refList(rec.evidence);
    const proposalOpen = rec.proposal?.status === "pending";
    if (proposalOpen && s.canManageStrategy)
      html +=
        form(
          "proposal-accept",
          note("확인하면 지시 주문이 되어 자율 주문 일시중지 중에도 정규장에 검사 후 전송될 수 있습니다.") +
            (s.mode === "live" ? password() : ""),
          "제안 확인 · 주문",
        ) + form("proposal-dismiss", "", "제안 거절");
    if (
      !proposalOpen &&
      !(s.autonomousLive && rec.orderClass === "autonomous") &&
      s.mode === "live" &&
      s.liveEnabled &&
      rec.price > 0 &&
      Number.isInteger(rec.quantity) &&
      rec.quantity > 0 &&
      ["buy", "sell"].includes(rec.side) &&
      !(rec.side === "buy" && rec.aiGate === "stopped")
    )
      html += form("approve", password(), "표시된 실전 주문 승인");
    if (s.canManageStrategy) html += lineageView.section("candidate:" + rec.id);
    dialog(rec.name + " 장전 판단", html, { kind, id, candidate: { ...rec }, expectedVersion:s.settingsVersion });
    void lineageView.fill();
  }
  if (kind === "news") {
    let url;
    try {
      const parsed = new URL(rec.url);
      if (parsed.protocol === "https:") url = parsed.href;
    } catch {}
    dialog(
      rec.title,
      note(clock(rec.asOf)) +
        "<p>" +
        esc(rec.summary) +
        "</p>" +
        (url
          ? '<a href="' +
            esc(url) +
            '" target="_blank" rel="noopener noreferrer">원문 보기</a>'
          : ""),
      { kind, id },
    );
  }
  if (kind === "event")
    dialog(
      rec.event,
      row("시각", rec.orderId || "", clock(rec.asOf)) +
        "<p>" +
        esc(rec.detail) +
        "</p>",
      { kind, id },
    );
}
async function submitAction(event) {
  const f = event.target.closest("form[data-form]");
  if (!f) return;
  event.preventDefault();
  if (!snapshot) return;
  const values = Object.fromEntries(new FormData(f));
  const type = f.dataset.form,
    ctx = dialogContext,
    s = snapshot,
    id = epoch,
    button = f.querySelector("button");
  const stopping=type==="control"&&["pause","halt"].includes(ctx?.id);
  const changesOrders=stopping||orderChange(type,ctx);
  let submitted=false;
  // A slow report must not prevent an urgent stop. The button itself prevents double submits.
  if(button.disabled || (busy&&!stopping))return;
  if(!stopping)busy=true;
  button.disabled = true;
  try {
    if(type==="control"&&s.canManageStrategy!==true)throw Error("오너 로그인이 필요합니다.");
    if(orderChange(type,ctx)){
      if(!deskCanApprove())throw Error(approvalWait);
      if(ctx?.expectedVersion!==undefined&&ctx.expectedVersion!==s.settingsVersion)
        throw Error("운용 설정이 변경되었습니다. 창을 닫고 최신 상태에서 다시 검토하세요.");
    }
    let path, body;
    switch (type) {
      case "control":
        path = "control";
        body = { action: ctx.id, expectedVersion:ctx.expectedVersion, password:values.password };
        break;
      case "mandate": {
        // Empty means no limit; anything else must be a positive number ("-" must not become "no limit").
        const amount = (v) => {
          if (v === "" || v == null) return null;
          const x = Number(String(v).replaceAll(",", ""));
          if (!Number.isFinite(x) || x <= 0) throw Error("한도는 0보다 큰 숫자이거나 비워 두어야 합니다.");
          return x;
        };
        path = "mandate";
        body = {
          expectedVersion: ctx.version,
          markets: ["KR", "US"].filter((m) => values["market" + m] === "on"),
          orderMax: { KR: amount(values.krOrderMax), US: amount(values.usOrderMax) },
          dailyBuyMax: { KR: amount(values.krDailyBuyMax), US: amount(values.usDailyBuyMax) },
          maxWeightPct: amount(values.maxWeightPct),
          dailyLossPct: amount(values.dailyLossPct),
          ...(s.mode === "live" ? { password: values.password } : {}),
        };
        break;
      }
      case "autolive":
        path = "autonomous-live";
        body = { enabled: ctx.id === "on", password: values.password };
        break;
      case "proposal-accept":
      case "proposal-dismiss":
        path = "proposals";
        body = {
          candidateId: ctx.id, expectedVersion:ctx.expectedVersion,
          decision: type === "proposal-accept" ? "accept" : "dismiss",
          ...(s.mode === "live" && type === "proposal-accept" ? { password: values.password } : {}),
        };
        break;
      case "report":
        path = "report";
        body = {};
        break;
      case "report-settings":
        path = "report-settings";
        body = {
          expectedVersion: ctx.policy.version,
          enabled: values.enabled === "on",
          prompts: Object.fromEntries(ctx.policy.formats.map(({kind})=>[kind, values[kind]])),
        };
        break;
      case "times": {
        const times = values.times
          .trim()
          .split(/[,\s]+/)
          .filter(Boolean);
        if (
          times.some((v) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ||
          times.length !== new Set(times).size
        )
          throw Error("중복되지 않는 HH:mm 시각을 입력하세요.");
        path = "report-times";
        body = { times };
        break;
      }
      case "cashflow":
        if (s.mode !== "live")
          throw Error("운영 계좌의 일별 명세 확인 화면에서 저장하세요.");
        path = "cashflow";
        body = { day: values.day, netKrw: Number(values.netKrw) };
        break;
      case "enable":
        if (s.mode !== "live" || s.liveEnabled)
          throw Error("활성화 상태를 다시 확인하세요.");
        path = "live-enable";
        body = { password: values.password, confirm: true };
        break;
      case "approve": {
        const c = s.candidates.find((x) => x.id === ctx.id);
        if (
          s.mode !== "live" ||
          !s.liveEnabled ||
          !c ||
          ["market", "symbol", "side", "quantity", "price", "tradingDate"].some(
            (k) => c[k] !== ctx.candidate[k],
          )
        )
          throw Error("표시된 주문 조건이 바뀌었습니다. 다시 검토하세요.");
        path = "approve";
        body = { candidateId: ctx.id, expectedVersion:ctx.expectedVersion, password: values.password };
        break;
      }
      case "reconcile":
        if (s.mode === "fixture")
          throw Error("합성 계좌에서는 대조 요청을 보낼 수 없습니다.");
        path = "reconcile";
        body = {
          orderId: ctx.id,
          brokerId: values.brokerId.trim(),
          password: values.password,
        };
        break;
      default:
        throw Error("알 수 없는 작업입니다.");
    }
    submitted=true;
    const result=await request("/api/" + path, body);
    if (id !== epoch) return;
    if(stopping && result?.ok!==true)throw Error("서버 응답을 확인하지 못했습니다.");
    // No later operation may rely on the snapshot from before this action.
    if(changesOrders)invalidateApproval();
    if (dialogContext===ctx&&byId("detail").open) byId("detail").close();
    if (type === "report") archiveView.refresh("reports");
    feedback(stopping?"서버가 정지 요청을 받았습니다. 최신 상태를 확인하고 있습니다.":"요청을 처리했습니다.");
    await refresh();
    if(stopping&&id===epoch){
      const confirmed=deskCanApprove() && (ctx.id==="halt"?snapshot.halted===true:snapshot.running===false);
      feedback(confirmed?(ctx.id==="halt"?"비상 정지 상태를 확인했습니다.":"자율 주문 일시중지 상태를 확인했습니다."):
        "정지 여부 확인 대기 중입니다. 연결 복구 후 최신 운용 상태를 확인하세요.",!confirmed);
    }
  } catch (e) {
    if (id !== epoch) return;
    const message=stopping?"정지 결과를 확인하지 못했습니다. 최신 운용 상태를 확인하세요. "+e.message:e.message;
    if(e.status===401)signOut();
    else if(submitted && changesOrders){
      invalidateApproval();
      queueRefresh();
    }
    if (dialogContext===ctx&&byId("detail").open) byId("dialogError").textContent = message;
    else feedback(message, true);
  } finally {
    if (id === epoch) {
      if(!stopping)busy=false;
      button.disabled = false;
      const pw = f.querySelector("input[type=password]");
      if (pw) pw.value = "";
      syncApprovalForm();
    }
  }
}
document.addEventListener("submit", submitAction);
document.addEventListener("click", (event) => {
  const el = event.target.closest("button");
  if (!el) return;
  if (el.id === "checkUsPower") void checkUsPower(el);
  else if (el.dataset.journalFilter!=null) {
    journalFilter=el.dataset.journalFilter;
    if(journalFilter && !snapshot.orders.some(o=>o.id===deskFocus?.orderId && orderOrigin(o)===journalFilter))deskFocus=null;
    drawData();
    byId("data").querySelector(".ds-orders")?.scrollTo(0,0);
    byId("data").querySelector('[data-journal-filter][aria-pressed="true"]')?.focus({preventScroll:true});
  }
  else if (el.dataset.assetSymbol) openRelated("portfolio",{market:el.dataset.assetMarket,symbol:el.dataset.assetSymbol});
  else if (el.dataset.assetCurrency) {
    assetCurrency=el.dataset.assetCurrency;
    drawData();
    document.querySelector('button[data-asset-currency][aria-pressed="true"]')?.focus({preventScroll:true});
  }
  else if (el.dataset.navReview != null) navigate("evaluations", true);
  else if (el.dataset.page) {
    deskHistory=[];
    if(el.dataset.page!==page && el.dataset.page!=="home" && el.dataset.page!=="notices")deskFocus=null;
    navigate(el.dataset.page);
    if(el.dataset.page!=="notices")window.scrollTo(0,0);
  }
  else if (el.dataset.detail) details(el.dataset.detail, el.dataset.key);
});
byId("auth").onsubmit = (e) => {
  e.preventDefault();
  if(deskCore) void login("/api/session", { password: byId("password").value, browser: true, remember: byId("remember").checked });
};
function setTheme(light) {
  document.documentElement.dataset.theme=light?"light":"dark";
  byId("themeSwitch").setAttribute("aria-pressed", String(light));
}
byId("themeSwitch").onclick=()=>{
  const light=document.documentElement.dataset.theme!=="light";
  setTheme(light);
  try {localStorage.setItem("desk-theme",light?"light":"dark");} catch {}
};
try {setTheme(localStorage.getItem("desk-theme")==="light");} catch {}
byId("demo").onclick = () => login("/api/demo-session", {});
byId("logout").onclick = () => {
  const old = session;
  signOut();
  const id=epoch;
  void request("/api/logout", {}, old).catch(() =>
    id===epoch&&feedback(
      "로컬 세션을 닫았습니다. 서버 만료 전까지 이전 세션이 유지될 수 있습니다.",
      true,
    ),
  );
};
byId("close").onclick = () => byId("detail").close();
byId("detail").addEventListener("close", () => {
  dialogContext = null;
  byId("dialogBody").replaceChildren();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && session) void refresh();
});
window.addEventListener("offline",()=>{
  if(!session)return;
  authenticatedStream=null;
  invalidateApproval();
  ws?.close();
});
window.addEventListener("online",()=>{if(session)void refresh();});
async function startDesk(){
  document.querySelector(".rail-end").prepend(byId("axFab"));
  const submit = byId("auth").querySelector("button");
  submit.disabled = true;
  const [core, model, perf] = await Promise.all([import("/desk-core.js"),import("/desk-model.js"),import("/performance.js")]);
  performanceScreen=perf.performanceView;
  deskCore = {...core,...model};
  menuGroups = deskCore.integratedTabs(false);
  ownerPages = new Set(deskCore.integratedOwnerIds);
  ownSection = new Set([...ownerPages,...performancePages,"gurus","disclosures","calendar"]);
  submit.disabled = false;
  const previousDevice = savedDevice();
  if (previousDevice) void login("/api/browser-session", { device: previousDevice });
  byId("demo").hidden = !(await request("/api/session-info", undefined, "")).demo;
}
void startDesk().catch(e=>feedback(e.message,true));
