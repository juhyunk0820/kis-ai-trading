"use strict";
// Owner-only AI operations. Selecting a tab never starts a test or a paid request.
const qualityView = (() => {
  const tabs = [["quality", "답변 품질"], ["graph", "검색 비교"], ["compare", "모델 비교"], ["jobs", "자동 점검"], ["budgets", "비용·생산성"]];
  const scenarios = {simulation:"AX 합성", "report-simulation":"보고서 합성", "model-ax":"AX 모델", "model-report":"보고서 모델", smoke:"단일 연결"};
  const roles = {supervisor:"총괄 AI", preopen:"장전 판단", report:"보고서", weekly_review:"주간 리뷰", strategy_lab:"전략 연구", knowledge:"지식 검색", other:"기타"};
  const tasks = {ax_read:"AX 읽기 전용", portfolio_report:"포트폴리오 보고서"};
  const scopes = {ax:["AX 30문항",56,"ax_read"],report:["보고서 6문항",12,"portfolio_report"],smoke:["연결 확인 1문항",1,"portfolio_report"],study:["직접 측정용 자료",18,"ax_read"]};
  const api = (path, body, method) => request("/api/ai/quality/" + path, body, undefined, method);
  const stamp = v => v ? new Date(v).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}) + " KST" : "—";
  const usd = n => n == null ? "미확정" : Number(n).toLocaleString("en-US",{maximumFractionDigits:10})+" USD";
  const time = n => n == null ? "—" : Number((n / 1000).toFixed(3)) + "초";
  const pct = n => n == null ? "미완료" : (100*n).toFixed(1)+"%";
  const btn = (key,text,id="",disabled=false) => '<button type="button" data-q="'+key+'" data-id="'+esc(id)+'"'+(disabled?" disabled":"")+'>'+esc(text)+'</button>';
  const panel = (title,content) => '<section class="panel"><h2>'+esc(title)+'</h2>'+content+'</section>';
  const row = content => '<div class="q-row">'+content+'</div>';
  const headline = title => row('<h2>'+esc(title)+'</h2>'+btn("refresh","새로고침"));
  const option = (id,text,current) => '<option value="'+esc(id)+'"'+(id===current?" selected":"")+'>'+esc(text)+'</option>';
  const table = (headers, rows) => rows.length ? '<div class="ops-scroll"><table class="ops-table"><thead><tr>'+
    headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join("")+'</tr></thead><tbody>'+
    rows.map(cells=>'<tr>'+cells.map(c=>'<td>'+esc(c??"—")+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>' : note("기록이 없습니다.");
  const details = (label,body,open=false) => '<details'+(open?' open':'')+'><summary>'+esc(label)+'</summary>'+body+'</details>';
  const mark = (label,good) => '<strong class="'+(good?"q-ok":"q-warn")+'">'+esc(label)+'</strong>';
  const reportTitle = {R01:"시장 종가", R02:"체결 및 잔여 수량", R03:"자산 평가", R04:"환산 근거", R05:"체결 정정", R06:"기사 제목"};

  function attempt(a) {
    const pass = a.pass && !a.error && !a.leaks && a.required===a.supported;
    const outcome = a.error ? "실행 실패" : a.corrected ? (pass?"정정 후 통과":"정정 후 실패") : pass?"통과":"미통과";
    const evidence = a.evidence || [];
    const excluded = a.excluded || [];
    const proofs = (a.claims||[]).map(c=>[c.key??c.field,c.value,c.unit,(c.refs||[c.ref]).join(" · ")]);
    return '<article class="q-card">'+row('<h3>'+esc(a.arm+" · "+(a.resolvedModel||a.model||(a.arm==="A"?"질문 시점":"판단 시점")))+'</h3>'+mark(outcome,pass))+
      note((a.denied?"권한 거부 검증 · ":"")+"필수 근거 "+a.supported+" / "+a.required+" · 위반 "+a.leaks+"건 · 최초 "+(a.firstPass?"통과":"미통과"))+
      (a.inputLeaks!=null?note("입력 "+a.inputLeaks+" · 응답 시도 "+a.attemptedOutputLeaks+" · 화면 "+a.screenLeaks):"")+
      (a.error?mark(a.error,false):"")+(a.errors?.length?note(a.errors.join(" · ")):"")+
      '<h4>사실별 답변과 인용</h4>'+table(["항목","값","단위","근거"],proofs)+
      (a.evidence ? details("전달한 근거 "+evidence.length+"건",table(["참조","관측","판"],evidence.map(x=>[x.ref,stamp(x.observedAt),x.revision])))+
        details("제외한 근거 "+excluded.length+"건",table(["참조","사유"],excluded.map(x=>[x.ref,x.reason]))) : "")+
      note(a.calls?"호출 "+a.calls+"회 · "+time(a.elapsedMs)+" · "+usd(a.costUsd):"모델 호출 없음")+'</article>';
  }
  function metrics(summary) {
    const arms=[summary.a,summary.b];
    return table(["구분","통과","최초 통과","정정 성공 / 시도","필수 근거","위반","오류","중앙값 / p95","비용"],
      arms.map((m,i)=>[i?"B":"A",m.pass+" / "+m.total+" · "+pct(m.passRate),m.firstPass,m.recovered+" / "+m.corrected,
        m.supported+" / "+m.required,m.leaks,m.errors,m.calls?time(m.median)+" / "+time(m.p95):"—",m.unpriced?usd(m.knownCostUsd)+" + 미확정 "+m.unpriced+"건":m.attempted?usd(m.costUsd):"—"]));
  }
  function result(run,selected,questions,assignments) {
    const s=run.summary, ids=[...new Set(run.attempts.map(a=>a.id))].sort();
    const pick=ids.includes(selected)?selected:ids[0], attempts=run.attempts.filter(a=>a.id===pick);
    const a=assignments?.find(x=>x.task===s.task);
    const eligible=s.eligible && a?.revision===s.assignmentRevision && a?.mode==="paper" && Date.now()-Date.parse(run.createdAt)<86400000;
    const q=attempts[0];
    const info=q?.question||questions.find(x=>x.id===pick)?.question||reportTitle[pick]||"";
    return panel((scenarios[run.scenario]||"비교")+" · "+stamp(run.createdAt),
      note(s.method||q?.method||"합성 자료 검증")+metrics(s)+
      (run.scenario==="simulation"?note(["입력에 섞인 제한 자료","응답에 포함하려 한 자료","화면 노출"].map((label,i)=>{
        const field=["inputLeaks","attemptedOutputLeaks","screenLeaks"][i];
        const count=arm=>run.attempts.filter(t=>t.arm===arm).reduce((n,t)=>n+(t[field]||0),0);
        return label+" A "+count("A")+"건 → B "+count("B")+"건";
      }).join(" · ")):"")+
      note("개선 "+(s.improvements.join(", ")||"없음")+" · 악화 "+(s.regressions.join(", ")||"없음")+" · 양쪽 실패 "+(s.bothFail.join(", ")||"없음")+" · 누락 "+(s.missing.join(", ")||"없음"))+
      (s.reviewBlocks?.length?mark(s.reviewBlocks.join(" · "),false):"")+
      (eligible?btn("promote",tasks[s.task]+"에 "+s.models[1]+" 적용 검토",s.task):s.eligible?note("최신 설정과 일치하는 24시간 이내 비교만 모델 비교 탭에서 적용할 수 있습니다."):"")+
      (q?'<label>비교 항목<select id="qualityCase">'+ids.map(id=>option(id,id+" · "+(questions.find(x=>x.id===id)?.question||reportTitle[id]||""),pick)).join("")+'</select></label>'+
        '<h3>'+esc(pick+" · "+info)+'</h3>'+note("조회 "+stamp(q.asOf)+(q.cutoff?" · 판단 기준 "+stamp(q.cutoff):""))+
        '<div class="q-grid">'+attempts.sort((a,b)=>a.arm.localeCompare(b.arm)).map(attempt).join("")+'</div>':note("실행된 항목이 없습니다."))+
      details("실행 정보",note(run.id+" · 자료 판 "+run.datasetRev)+attempts.map(t=>note(t.arm+" · 입력 "+t.inputHash+" · 프롬프트 "+(t.promptVersion||"—"))).join("")));
  }
  function runHistory(data,run) {
    if(!data.runs.length) return note("저장된 비교가 없습니다.");
    return '<label>최근 비교 기록<select id="qualityRun"><option value="">기록 선택</option>'+
      data.runs.map(x=>option(x.id,stamp(x.createdAt)+" · "+scenarios[x.scenario]+" · A "+x.summary.a.pass+" / B "+x.summary.b.pass,x.id===run?.id?x.id:"")).join("")+'</select></label>';
  }
  function simulation(data) {
    const issues={invalid_source:"미전달·오류 출처 제외",invalid_citation:"인용 번호 불일치",amount_or_currency:"금액·통화 확인 불가",unsupported_order:"주문 근거 부족",corrected_fill:"원장으로 체결 수량 정정"};
    const checks=data.checks.map(x=>[stamp(x.at),x.task,(x.citations||[]).map(c=>c.label||c.id).join(" · ")||"없음",
      x.corrected?"예":"아니요",(x.issues||[]).map(k=>issues[k]||k).join(" · ")||"이상 없음"]);
    return panel("고정 자료 비교",note("공통 질문과 정해진 답변으로 조회 시점과 정정 절차를 검증합니다. 실제 모델 성능이나 수익률을 측정하지 않습니다.")+
      row(btn("simulation","AX 합성 비교 · 30문항")+btn("reports","보고서 합성 비교 · 6문항")+mark("외부 호출 0회",true))+
      runHistory(data))+
      details("최근 운영 답변 검증 · "+checks.length+"건",table(["시각","업무","인용","정정","검사 결과"],checks));
  }

  function compare(data,scope,recap,run) {
    const {assignments,history}=data.assignments;
    const paper=data.mode==="paper";
    const [,calls,task]=scopes[scope];
    const current=assignments.find(a=>a.task===task)?.model;
    const models=assignments.map(a=>'<article class="q-card"><h3>'+esc(tasks[a.task])+'</h3><strong>'+esc(a.model||"미등록")+'</strong>'+
      note((a.assigned?"업무 지정":"역할 기본값")+" · 이전 모델 "+(a.previousModel||"—"))+
      (a.issue?mark(a.issue,false):"")+(a.canRollback&&paper?btn("rollback","이전 모델 복구 검토",a.task):"")+'</article>').join("");
    const form='<form id="qualityGrant"><label>시험 범위<select id="qualityScope">'+Object.keys(scopes).map(k=>option(k,scopes[k][0],scope)).join("")+'</select></label>'+
      '<label>'+(scope==="study"?"등록된 기본 모델 ID":"현재 모델 A")+'<input name="base" required maxlength="64" '+(scope==="study"?'':'readonly value="'+esc(current)+'"')+'></label>'+
      (scope==="ax"||scope==="report"?'<label>후보 모델 B<input name="candidate" required maxlength="64" autocomplete="off"></label>':"")+
      '<label>총 상한 (USD)<input name="limit" type="number" min="0.000001" max="1000000" step="0.000001" required></label>'+
      '<button type="submit">최대 '+calls+'회 승인 검토</button></form>';
    const approvals=data.grants.map(g=>{
      const active=g.status==="approved";
      const status=active&&g.claimedAt?"실행 중":({approved:"승인됨",completed:"완료",expired:"만료",failed:"실패",cancelled:"취소됨"}[g.status]||g.status);
      const launch=paper&&active&&!g.claimedAt&&g.scope!=="study"?btn("paid","유료 실행 검토",g.id):"";
      return '<article class="q-card">'+row('<h3>'+esc(scopes[g.scope]?.[0])+'</h3>'+mark(status,active||g.status==="completed"))+
        note(g.models.join(" / ")+" · 최대 "+g.maxCalls+"회 · "+usd(g.maxUsd)+" · 만료 "+stamp(g.expiresAt))+
        (g.scope==="study"&&active?note("측정 스크립트용 승인 ID "+g.id):"")+
        row(launch+(paper&&active?btn("cancel","승인 취소",g.id):""))+'</article>';
    }).join("");
    return panel("업무별 모델",'<div class="q-grid">'+models+'</div>'+note("실제 비교를 통과한 후보만 24시간 안에 적용할 수 있습니다. 자동 승격은 없습니다.")+
      runHistory(data,run)+details("변경 이력",table(["시각","업무","작업","이전","변경"],history.map(h=>[stamp(h.at),tasks[h.task],{promote:"적용",rollback:"복구",role:"역할 변경"}[h.action],h.previousModel,h.model]))))+
      panel("유료 합성 시험",note("등록한 단가와 실험 예산을 먼저 확인하세요. 승인은 1시간 동안 유효하며 실행은 별도입니다. 직접 측정용 자료는 전용 스크립트에서 실행합니다.")+
        (paper?form:mark("모의 환경에서만 승인할 수 있습니다.",false))+(approvals||note("최근 승인 없음")))+
      panel("과거 장전 판단 재생",note("종료 회차의 원본과 고정 규칙을 비교합니다. 모델 호출·주문·승격은 수행하지 않습니다.")+
        (data.replay.map(r=>row('<span>'+esc(r.day+" · "+r.market+" · "+r.reason)+'</span>'+(r.available?btn("replay","판단 비교",r.marker):""))).join("")||note("종료 회차가 없습니다."))+
        (recap?'<h3>'+esc(recap.market+" · "+recap.day)+'</h3>'+note(recap.reason)+table(["종목","원제안","가정","기존 제한","가정 제한"],recap.changes.map(c=>[c.symbol,c.original+" "+c.quantityBefore+"주",c.simulated+" "+c.quantityAfter+"주",c.originalRisk,c.risk])):""));
  }
  function jobs(data) {
    const labels={published:"발행 완료",queued:"대기",waiting_data:"자료 대기",running:"실행 중",retry_wait:"재시도 대기",failed:"실패",blocked:"중단",paused:"정지"};
    return panel("정기 점검",row(mark(data.enabled?"예약 사용 중":"예약 정지",data.enabled)+btn("schedule",data.enabled?"예약 정지":"예약 시작"))+
      note("장 마감 후 주문과 체결을 대조하고 매주 품질을 요약합니다. 자동매매와 보고서 발행 설정은 별도로 유지됩니다."))+
      (data.jobs.map((j,i)=>details(j.period+" · "+(j.kind==="weekly"?"주간 요약":j.market+" 마감 "+j.pass+"차")+" · "+(labels[j.status]||j.status),
        note("예약 "+stamp(j.scheduledAt)+" · 갱신 "+stamp(j.updatedAt)+" · 시도 "+j.attempts+"회 · 단계 "+j.stage)+
        (j.reason?mark(j.reason,false):"")+(j.nextAttempt?note("다음 시도 "+stamp(j.nextAttempt)):"")+
        (j.result?'<h3>'+esc(j.result.title)+'</h3>'+note(j.result.revision+"판 · "+stamp(j.result.asOf))+j.result.lines.map(s=>'<p>'+esc(s)+'</p>').join(""):"")+
        row((j.canResume?btn("resume","이어서 실행",j.id,!data.enabled):"")+(j.canRecheck?btn("recheck","재확인",j.id,!data.enabled):"")),i===0)).join("")||note("점검 기록이 없습니다."));
  }
  function study(s,preview) {
    return details((preview?"저장 전 확인 · ":"")+stamp(s.startedAt)+" · 유효 "+s.eligiblePairs+" / 3쌍",
      note("평균 사람 시간 차이 (수동 − AX) "+(s.meanHumanDifferenceMs==null?"비교 불가":time(s.meanHumanDifferenceMs)))+
      table(["방식","통과","사람 시간","모델 시간","정정","근거 누락","이탈","모델 실패"],s.summary.map(m=>[m.method==="manual"?"수동":"AX",m.passed+" / "+m.completed,time(m.humanMs),m.method==="manual"?"—":time(m.modelMs),m.corrections,m.missing+" / "+m.facts,m.hidden,m.modelFailures]))+
      table(["질문","수동","AX 검토","비교"],s.pairs.map(p=>[p.id,time(p.manualMs),time(p.axMs),p.eligible?time(p.differenceMs):p.hidden?"이탈 제외":"미통과 제외"]))+
      (preview?row(btn("study-save","검증한 결과 저장")+btn("study-dismiss","닫기")):btn("study-delete","결과 삭제",s.fingerprint)),preview);
  }
  function budgets(data,key,preview) {
    const rows=data.budgets.roles;
    const b=rows[key];
    const label=r=>(r.scope==="operation"?"운영":"실험")+" · "+roles[r.role];
    return panel("역할별 일일 한도 · "+data.budgets.day,note("서울 자정 기준입니다. 정산 전 예약과 보류액은 다음 날에도 남을 수 있습니다. 한도 없는 운영 호출은 아래 집계에서 빠지며 전체 사용량은 개요에서 확인할 수 있습니다.")+
      table(["구분","정산","예약","보류","미확정","일일 한도","경고","초과 시"],rows.map(r=>[label(r),usd(r.spentUsd),usd(r.reservedUsd),usd(r.heldUsd),r.unknown+"건",r.limitUsd==null?"미설정":usd(r.limitUsd),r.limitUsd==null?"—":r.warnPct+"%",r.policy==="block"?"차단":"경고"]))+
      '<form id="qualityBudget"><label>적용 대상<select id="qualityRole">'+rows.map((r,i)=>option(i,label(r),key)).join("")+'</select></label>'+
      '<label>한도 (USD)<input name="limit" type="number" min="0.0000000001" step="0.0000000001" placeholder="미설정" value="'+esc(b.limitUsd)+'"></label>'+
      '<label>경고 (%)<input name="warn" type="number" required min="1" max="99" value="'+esc(b.warnPct)+'"></label>'+
      '<label>초과 시<select name="policy">'+(b.scope==="operation"?option("warn","경고만",b.policy):"")+option("block","호출 차단",b.policy)+'</select></label>'+
      '<button type="submit">한도 변경 검토</button></form>'+note("한도 칸을 비우면 일일 한도를 해제합니다. 실험은 별도 승인 상한이 항상 적용됩니다."))+
      panel("직접 측정 · #96",note("ops/ax-study.html에서 완료한 AX-human JSON을 불러옵니다. 파일은 서버 검산 후 요약만 저장합니다. 두 방식 모두 통과하고 화면 이탈이 없는 쌍만 비교합니다. 시간은 직접 기록한 값입니다.")+
      '<label>측정 파일 선택<input type="file" id="qualityFile" accept=".json,application/json"></label>'+
      (preview?study(preview,true):"")+(data.studies.map(s=>study(s,false)).join("")||note("아직 저장한 측정이 없습니다.")));
  }

  function mount(root,tab) {
    // Keep previews and task revisions bound to this panel. Logging out detaches it.
    let data=null, run=null, selected="", preview=null, raw=null, busy=false, role=0, scope="ax", recap=null;
    const oversight=tab==="jobs"&&typeof oversightView!=="undefined";
    root.innerHTML='<p role="status" aria-live="polite"></p>'+(oversight?'<div data-oversight-root></div>':"")+'<div class="q-content"></div>';
    if(oversight)oversightView.mount(root.querySelector("[data-oversight-root]"));
    const status=root.querySelector('[role="status"]'), content=root.querySelector(".q-content");
    const draw=()=>{
      let body="";
      if (tab==="jobs") body=jobs(data);
      if (tab==="budgets") body=budgets(data,role,preview);
      if (tab==="quality") body=simulation(data);
      if (tab==="graph") {
        const report=data.comparison;
        body=report?panel(report.title,table(["평가 항목","기존 AX","GraphRAG","비고"],
          report.rows.map(r=>[r.name,r.a,r.b,r.note]))+note(report.note)):note("아직 비교 결과가 없습니다.");
      }
      const shadow=tab==="compare"&&data.mode!=="live"&&typeof shadowView!=="undefined";
      if (tab==="compare") body=compare(data,scope,recap,run)+(shadow?'<div data-shadow-root></div>':"");
      const inspection=run?result(run,selected,data.questions,data.assignments?.assignments):"";
      content.innerHTML=headline(tabs.find(([id])=>id===tab)[1])+(tab==="compare"?inspection+body:body+inspection);
      if(shadow)shadowView.mount(content.querySelector("[data-shadow-root]"));
    };
    async function load() {
      if(tab==="graph") data=await api("graph");
      else if(tab==="jobs") data=await api("jobs");
      else {
        const extras=tab==="compare"?["assignments","grants","replay"]:tab==="budgets"?["budgets"]:[];
        const [base,...others]=await Promise.all(["runs",...extras].map(k=>api(k)));
        data={...base,...Object.fromEntries(extras.map((k,i)=>[k,others[i]]))};
      }
    }
    async function act(work,message="처리 중입니다…") {
      if(busy || !root.isConnected) return;
      busy=true;
      status.textContent=message;
      status.className="meta";
      content.inert=true;
      try {
        const text=await work();
        if(!root.isConnected) return;
        draw();
        status.textContent=text||"";
        if(text) status.scrollIntoView({block:"nearest"});
      } catch (error) {
        status.textContent=error.message||"작업을 완료할 수 없습니다.";
        status.className="q-warn";
        if(!data) content.innerHTML=btn("refresh","다시 조회");
        if(root.isConnected) status.scrollIntoView({block:"nearest"});
      } finally { busy=false; content.inert=false; }
    }
    async function click(action,id) {
      if(action==="refresh") {await load(); recap=null; return "기록을 갱신했습니다.";}
      if(action==="simulation"||action==="reports") {
        run=await api("runs",{kind:action,requestKey:crypto.randomUUID()});
        selected="";
        data.runs=[run,...data.runs.filter(x=>x.id!==run.id)].slice(0,20);
        return "합성 자료 비교를 저장했습니다. 항목을 선택해 A와 B를 대조하세요.";
      }
      if(action==="study-save"&&preview&&raw) {
        const saved=await api("studies",{study:raw});
        data.studies=[saved,...data.studies.filter(x=>x.fingerprint!==saved.fingerprint)].slice(0,20);
        raw=preview=null;
        return saved.duplicate?"동일한 기록이 이미 있습니다.":"측정 요약을 저장했습니다.";
      }
      if(action==="study-dismiss") { raw=preview=null; return; }
      if(action==="study-delete") {
        const file=data.studies.find(s=>s.fingerprint===id);
        if(!file||!confirm(stamp(file.startedAt)+" 측정 요약을 삭제할까요?"))return;
        await api("studies/"+id,undefined,"DELETE");
        data.studies=data.studies.filter(s=>s.fingerprint!==id);
        return "측정 요약을 삭제했습니다.";
      }
      if(action==="replay") {
        const {marker,revision}=data.replay.find(r=>r.marker===id&&r.available);
        recap=await api("replay",{marker,revision});
        return;
      }
      if(["schedule","resume","recheck"].includes(action)) {
        const txt=action==="schedule"?(data.enabled?"예약을 정지":"예약을 시작"):action==="resume"?"점검을 재개":"점검을 다시 요청";
        if(!confirm(txt+"할까요?")) return;
        data=await api("jobs",action==="schedule"?{action,enabled:!data.enabled,expectedRevision:data.revision}:{action,id});
        return "점검 설정을 반영했습니다.";
      }
      if(action==="promote"||action==="rollback") {
        const a=data.assignments.assignments.find(x=>x.task===id);
        const next=action==="promote"?run.summary.models[1]:a.previousModel;
        const phrase=action==="promote"?"모델 적용":"이전 버전 복구";
        if(!confirm(tasks[id]+" · "+a.model+" → "+next+"\n다음 요청부터 변경됩니다. "+phrase+"를 승인할까요?")) return;
        data.assignments=await api("assignments",{action,task:id,revision:a.revision,confirm:phrase,requestKey:crypto.randomUUID(),runId:action==="promote"?run.id:null});
        return phrase+" 완료";
      }
      if(action==="cancel"||action==="paid") {
        const g=data.grants.find(g=>g.id===id&&g.status==="approved");
        const desc=scopes[g.scope][0]+" · "+g.models.join(" / ")+" · 최대 "+g.maxCalls+"회 · "+usd(g.maxUsd);
        if(action==="cancel") {
          if(!confirm(desc+"\n승인을 취소할까요? 이미 발생한 비용은 유지됩니다.")) return;
          await api("grants/"+id,undefined,"DELETE");
        } else {
          if(g.claimedAt||g.scope==="study"||!confirm(desc+"\n등록된 API로 유료 합성 시험을 지금 실행할까요?")) return;
          status.textContent="유료 합성 시험 진행 중입니다. 탭을 닫아도 진행 중인 호출은 중지되지 않습니다.";
          run=await api("grants/"+id+"/run",{confirm:"승인한 시험 실행"});
          selected="";
        }
        if(root.isConnected) await load();
        return action==="paid"?"시험 기록을 확인하세요. 모델은 자동으로 변경되지 않습니다.":"승인을 취소했습니다.";
      }
    }
    root.addEventListener("click",e=>{
      const el=e.target.closest("button[data-q]");
      if(el) void act(()=>click(el.dataset.q,el.dataset.id));
    });
    root.addEventListener("change",e=>{
      const f=e.target;
      if(f.id==="qualityRun") void act(async()=>{
        const next=f.value;
        f.value=run?.id||"";
        run=next?await api("runs/"+encodeURIComponent(next)):null;
        selected="";
      });
      if(f.id==="qualityCase"){selected=f.value;draw();root.querySelector("#qualityCase")?.focus({preventScroll:true});}
      if(f.id==="qualityScope"){scope=f.value;draw();}
      if(f.id==="qualityRole"){role=Number(f.value);draw();}
      if(f.id==="qualityFile" && f.files[0]) void act(async()=>{
        const file=f.files[0];
        raw=preview=null;
        draw();
        if(file.size>256*1024) throw Error("AX-human 측정 파일 크기를 확인하세요.");
        let input;
        try { input=JSON.parse(await file.text()); } catch { throw Error("올바른 JSON 형식이 아닙니다."); }
        if(input?.study!=="KIS AX paired review"||input?.version!==1||!Array.isArray(input.attempts)||input.attempts.length!==6)
          throw Error("6회 응답을 완료한 AX-human JSON만 검산할 수 있습니다.");
        if(!root.isConnected) return;
        preview=await api("studies/preview",{study:input});
        raw=input;
        return "검산을 마쳤습니다. 저장 전 결과를 확인하세요.";
      },"파일 검산 중입니다…");
    });
    root.addEventListener("submit",e=>{
      e.preventDefault();
      const form=e.target, f=new FormData(form);
      if(form.id==="qualityBudget") {
        const b=data.budgets.roles[role], policy=f.get("policy"), limitUsd=f.get("limit")?Number(f.get("limit")):null;
        const warnPct=Number(f.get("warn"));
        if(!confirm((b.scope==="operation"?"운영":"실험")+" · "+roles[b.role]+" · "+(limitUsd==null?"일 한도 해제":usd(limitUsd)+" · "+warnPct+"% 경고")+
          "\n"+(policy==="block"?"비용 미확정 또는 한도 초과 시 해당 역할 호출을 차단합니다.":"호출을 차단하지 않습니다.")+" 변경할까요?"))return;
        void act(async()=>{
          data.budgets=await api("budgets/"+b.role,{scope:b.scope,expectedRevision:b.revision,limitUsd,warnPct,policy},"PUT");
          return "예산 정책을 저장했습니다.";
        });
      }
      if(form.id==="qualityGrant") {
        const models=[String(f.get("base")).trim()];
        if(f.has("candidate")) models.push(String(f.get("candidate")).trim());
        const maxUsd=Number(f.get("limit")), [name,maxCalls]=scopes[scope];
        if(!confirm(name+" · "+models.join(" / ")+" · 최대 "+maxCalls+"회 · "+usd(maxUsd)+"\n유료 합성 시험을 1시간 동안 승인할까요? 실행은 별도입니다."))return;
        void act(async()=>{
          await api("grants",{scope,models,maxCalls,maxUsd,requestKey:crypto.randomUUID(),confirm:"유료 합성 시험 승인"});
          if(root.isConnected) data.grants=await api("grants");
          return "승인했습니다. 아직 호출하지 않았습니다.";
        });
      }
    });
    void act(load,"기록을 조회하고 있습니다…");
  }
  return {tabs,has:tab=>tabs.some(([id])=>id===tab),mount};
})();
