"use strict";
// 전략 만들기 (말로 설명 → 규칙 확인 → 백테스트 → 결과 카드) and 전략 보관함. Numbers come from the server engine only.
const labView = (() => {
  const root = document.getElementById("lab");
  const fresh = () => ({
    page: "lab", market: "KR", prompt: "", templates: null, busy: "", error: "", draft: null, json: null,
    run: null, list: null, filter: { market: "", status: "", kind: "", grade: "" }, sort: "recent", symbol: "", years: "3", testShare: "0.4",
  });
  let st = fresh(), visit = 0;
  const pct = (v, d = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toFixed(d) + "%");
  const num = (v, d = 2) => (v == null ? "—" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: d }));
  const tone = (v) => (v == null || v === 0 ? "" : v > 0 ? "up" : "down");
  const statusNames = { draft: "초안", verified: "검증됨", signal: "시그널 켜짐", paused: "정지", archived: "보관" };
  const sourceNames = { owner: "내가 입력", ai: "AI 제안", derived: "AI 장전 판단에서 파생" };
  const reasonNames = { signal: "매도 조건", stop: "손절", target: "익절", time: "보유 기간", end: "기간 끝" };
  const regimeNames = { up: "상승장", sideways: "횡보장", down: "하락장" };

  // ---------- rule sentences ----------
  function operand(o) {
    if (!o) return "?";
    if ("value" in o) return num(o.value, 4);
    const n = o.period;
    return ({ close: "종가", open: "시가", high: "고가", low: "저가", volume: "거래량", sma: n + "일 이동평균", ema: n + "일 지수이동평균",
      rsi: "RSI(" + n + ")", atr: "ATR(" + n + ")", volumeRatio: "거래량 배수(직전 " + n + "일 평균 대비)", highest: "직전 " + n + "일 최고가",
      lowest: "직전 " + n + "일 최저가", macd: "MACD", macdSignal: "MACD 시그널", macdHist: "MACD 히스토그램",
      bbUpper: "볼린저 상단(" + (o.period ?? 20) + "," + (o.k ?? 2) + ")", bbLower: "볼린저 하단(" + (o.period ?? 20) + "," + (o.k ?? 2) + ")" })[o.ind] ?? o.ind;
  }
  function condition(c) {
    const l = operand(c.left), r = operand(c.right);
    if (c.op === "crossAbove") return l + "이(가) " + r + "을(를) 위로 돌파";
    if (c.op === "crossBelow") return l + "이(가) " + r + "을(를) 아래로 돌파";
    return l + " " + ({ ">": ">", "<": "<", ">=": "≥", "<=": "≤" })[c.op] + " " + r;
  }
  function group(g) {
    const all = g?.all ?? [], any = g?.any ?? [];
    if (!all.length && !any.length) return "<li>" + esc("조건 없음") + "</li>";
    return all.map((c) => "<li>" + esc(condition(c)) + "</li>").join("") +
      (any.length ? "<li>" + esc((all.length ? "그리고 다음 중 하나: " : "다음 중 하나: ") + any.map(condition).join(" · ")) + "</li>" : "");
  }

  // 정기 매수: same words as the server's scheduleText.
  function scheduleLine(sc, market) {
    const every = ({ day: "매 거래일", week: "매주 첫 거래일", month: "매월 첫 거래일" })[sc.every] ?? sc.every;
    const size = sc.shares != null ? sc.shares + "주" : Number(sc.amount ?? 0).toLocaleString("ko-KR") + (market === "KR" ? "원어치" : " USD어치");
    return every + " 개장 때 " + size;
  }
  function buyRule(r) {
    if (!r.schedule) return group(r.entry);
    const filtered = (r.entry?.all?.length ?? 0) + (r.entry?.any?.length ?? 0) > 0;
    return "<li>" + esc("정기 매수 · " + scheduleLine(r.schedule, r.market) + (filtered ? " (아래 조건일 때만)" : "")) + "</li>" + (filtered ? group(r.entry) : "");
  }
  function sellRule(r) {
    if (r.exit?.all?.length || r.exit?.any?.length) return group(r.exit);
    if (r.schedule) {
      const lines = [];
      if (r.stopLossPct != null || r.takeProfitPct != null) lines.push("손절·익절에 닿으면 평균단가 기준 전량 매도");
      if (r.maxHoldDays != null) lines.push("첫 매수 뒤 " + r.maxHoldDays + "거래일이 지나면 다음 개장 때 전량 매도");
      return (lines.length ? lines : ["팔지 않고 계속 모읍니다"]).map((l) => "<li>" + esc(l) + "</li>").join("");
    }
    return "<li>" + esc("매도 조건 없음 · 아래 한도로만 청산") + "</li>";
  }

  // ---------- create screen ----------
  function intro() {
    const chips = (st.templates ?? []).map((t, i) => '<button type="button" class="chip" data-template="' + i + '">' + esc(t.label) + "</button>").join("");
    return '<section class="panel"><div class="panel-head"><h2>① 말로 설명하기</h2><div class="controls" role="group" aria-label="시장">' +
      ["KR", "US"].map((m) => '<button type="button" data-market="' + m + '" aria-pressed="' + (st.market === m) + '">' + (m === "KR" ? "국내" : "미국") + "</button>").join("") +
      '</div></div><label>어떤 조건에서 사고팔지 적어 주세요<textarea id="labPrompt" maxlength="4000" rows="5" placeholder="예) 20일선이 60일선을 위로 뚫으면 사고, 아래로 뚫으면 판다. 손절 8%.">' + esc(st.prompt) + "</textarea></label>" +
      '<div class="controls lab-chips"><span class="meta">예시</span>' + chips + "</div>" +
      '<div class="controls"><button type="button" class="primary" data-act="parse"' + (st.busy ? " disabled" : "") + ">" + (st.busy === "parse" ? "변환 중…" : "전략으로 변환") + "</button>" +
      '<span class="meta">일봉 한 종목 규칙으로 바꿉니다. 숫자 계산은 서버 엔진이 합니다.</span></div></section>';
  }
  function limits(r) {
    const field = (key, label, unit) => '<label class="lab-limit">' + esc(label) + '<span><input type="number" min="0" step="any" data-limit="' + key + '" value="' +
      (r[key] ?? "") + '" placeholder="없음"> ' + unit + "</span></label>";
    let size = field("positionPct", "1회 투입 비중", "%");
    if (r.schedule) {
      // The unit is the size with a value; with both empty, the key the plan names, so a cleared box keeps shares as shares.
      const key = scheduleUnit(r.schedule), byShares = key === "shares";
      const opt = (v, label) => '<option value="' + v + '"' + (r.schedule.every === v ? " selected" : "") + ">" + label + "</option>";
      size = '<label class="lab-limit">정기 매수<span><select data-schedule="every">' + opt("day", "매 거래일") + opt("week", "매주") + opt("month", "매월") + "</select></span></label>" +
        '<label class="lab-limit">' + (byShares ? "1회 수량" : "1회 금액") + '<span><input type="number" min="0" step="' + (byShares ? "1" : "any") + '" data-schedule="' + key + '" value="' +
        (r.schedule[key] ?? "") + '"> ' + (byShares ? "주" : r.market === "KR" ? "원" : "USD") + "</span></label>";
    }
    return '<div class="lab-limits">' + field("stopLossPct", "손절", "%") + field("takeProfitPct", "익절", "%") + field("maxHoldDays", "최대 보유", "거래일") + size + "</div>";
  }
  function scheduleUnit(s) {
    return s.shares != null ? "shares" : s.amount != null ? "amount" : "amount" in s && !("shares" in s) ? "amount" : "shares";
  }
  function confirmCard() {
    const d = st.draft; if (!d) return "";
    const r = d.rules, costs = r.market === "KR" ? "수수료 0.015% · 매도 거래세 0.20% · 슬리피지 0.05%" : "수수료 0.25% · 슬리피지 0.05%";
    return '<section class="panel"><div class="panel-head"><h2>② 전략 확인' + (d.id ? " <small>v" + d.version + "</small>" : "") + "</h2>" +
      '<div class="controls"><button type="button" data-act="json">' + (st.json == null ? "원문(JSON) 편집" : "JSON 닫기") + '</button><button type="button" data-act="parse"' + (st.busy ? " disabled" : "") + ">잘못 이해했어요(다시 변환)</button></div></div>" +
      '<label>전략 이름<input id="labName" maxlength="80" value="' + esc(d.name) + '"></label>' +
      '<dl class="lab-sentence"><dt>대상</dt><dd>' + (r.market === "KR" ? "국내" : "미국") + " 한 종목 · 일봉</dd>" +
      "<dt>언제 사나요</dt><dd><ul>" + buyRule(r) + "</ul></dd><dt>언제 파나요</dt><dd><ul>" + sellRule(r) + "</ul></dd>" +
      "<dt>체결 가정</dt><dd>" + (r.schedule ? "정기 매수일 개장 시가 (실제 주문은 전날 종가 +2% 지정가)" : "봉 마감 확인 후 다음 봉 시가") + " · " + esc(costs) + "</dd></dl>" + limits(r) +
      (d.questions?.length ? '<div class="status-note"><strong>확인 필요</strong><ul>' + d.questions.map((q) => "<li>" + esc(q) + "</li>").join("") + "</ul></div>" : "") +
      (st.json != null ? '<label>규칙 JSON<textarea id="labJson" rows="14" spellcheck="false">' + esc(st.json) + '</textarea></label><div class="controls"><button type="button" data-act="applyJson">JSON 적용</button></div>' : "") +
      "</section>" + runForm();
  }
  function runForm() {
    const d = st.draft, symbol = st.symbol || (d.rules.market === "KR" ? "005930" : "AAPL");
    const opt = (v, label, cur) => '<option value="' + v + '"' + (cur === v ? " selected" : "") + ">" + label + "</option>";
    return '<section class="panel"><div class="panel-head"><h2>③ 백테스트</h2></div><div class="lab-run">' +
      '<label>종목 코드<input id="labSymbol" maxlength="12" value="' + esc(symbol) + '"></label>' +
      '<label>기간<select id="labYears">' + opt("1", "최근 1년", st.years) + opt("3", "최근 3년", st.years) + opt("5", "최근 5년", st.years) + opt("0", "저장된 전체", st.years) + "</select></label>" +
      '<label>검증 구간<select id="labTest">' + opt("0.3", "최근 30%", st.testShare) + opt("0.4", "최근 40%", st.testShare) + opt("0.5", "최근 50%", st.testShare) + "</select></label>" +
      '<button type="button" class="primary" data-act="run"' + (st.busy ? " disabled" : "") + ">" + (st.busy === "run" ? "계산 중…" : d.id ? "저장하고 다시 실행" : "저장하고 실행") + "</button></div>" +
      '<p class="meta">결과 카드는 자동 저장되고, 규칙을 바꾸면 새 버전으로 쌓입니다. 저장된 일봉만 씁니다.</p></section>';
  }

  // ---------- result card ----------
  function svgLine(values, w, h, min, max, cls) {
    const n = values.length, span = max - min || 1;
    return '<polyline class="' + cls + '" points="' + values.map((v, i) => ((i / Math.max(1, n - 1)) * w).toFixed(1) + "," + (h - ((v - min) / span) * h).toFixed(1)).join(" ") + '"/>';
  }
  function charts(run) {
    const eq = run.equity, w = 800, h = 200;
    if (eq.length < 2) return "";
    const values = eq.flatMap((p) => [p.equity, p.hold]), min = Math.min(...values), max = Math.max(...values);
    const closes = eq.map((p) => p.close), cmin = Math.min(...closes), cmax = Math.max(...closes), span = cmax - cmin || 1;
    const at = new Map(eq.map((p, i) => [p.day, i])), x = (day) => ((at.get(day) ?? 0) / (eq.length - 1)) * w, y = (v) => h - ((v - cmin) / span) * h;
    const marks = run.trades.map((t) => '<path class="mark-buy" d="M' + x(t.entryDay).toFixed(1) + "," + (y(t.entryPrice) + 4).toFixed(1) + " l-5,9 h10z\"/>" +
      '<path class="mark-sell" d="M' + x(t.exitDay).toFixed(1) + "," + (y(t.exitPrice) - 4).toFixed(1) + ' l-5,-9 h10z"/>').join("");
    const dd = Math.min(-0.01, ...eq.map((p) => p.drawdownPct));
    const area = "0,0 " + eq.map((p, i) => ((i / (eq.length - 1)) * w).toFixed(1) + "," + ((p.drawdownPct / dd) * 60).toFixed(1)).join(" ") + " " + w + ",0";
    return '<div class="lab-block"><h3>가격과 매매 <small><span class="up">▲ 매수</span> · <span class="down">▼ 매도</span></small></h3>' +
      '<svg class="lab-chart" viewBox="-6 -12 812 224" preserveAspectRatio="none" role="img" aria-label="가격 차트와 매매 위치">' + svgLine(closes, w, h, cmin, cmax, "price-line") + marks + "</svg>" +
      '<h3>자산 곡선 <small><span class="mint">━ 전략</span> · <span class="meta">━ 단순 보유</span></small></h3>' +
      '<svg class="lab-chart" viewBox="0 -4 800 208" preserveAspectRatio="none" role="img" aria-label="자산 곡선과 단순 보유 비교">' +
      svgLine(eq.map((p) => p.hold), w, h, min, max, "hold-line") + svgLine(eq.map((p) => p.equity), w, h, min, max, "equity-line") + "</svg>" +
      '<h3>낙폭 <small>최대 ' + pct(run.metrics.maxDrawdownPct) + "</small></h3>" +
      '<svg class="lab-dd" viewBox="0 0 800 62" preserveAspectRatio="none" role="img" aria-label="낙폭"><polygon points="' + area + '"/></svg>' +
      '<div class="split meta"><span>' + esc(eq[0].day) + "</span><span>" + esc(eq.at(-1).day) + "</span></div></div>";
  }
  function grade(g) {
    const mark = { pass: "✓", warn: "△", fail: "✕" };
    return '<div class="lab-block lab-grade"><div class="grade-badge grade-' + esc(g.letter) + '">' + esc(g.letter) + "<small>" + g.score + "점</small></div><ul>" +
      g.checks.map((c) => '<li class="check-' + c.state + '"><b>' + mark[c.state] + "</b> " + esc(c.label) + ' <span class="meta">' + esc(c.detail) + "</span></li>").join("") + "</ul></div>";
  }
  function monte(mc) {
    if (!mc) return '<div class="lab-block"><h3>견고성</h3>' + note("거래가 2회 이상이어야 몬테카를로를 계산합니다.") + "</div>";
    const max = Math.max(...mc.histogram.map((b) => b.count)) || 1, w = 800 / mc.histogram.length;
    const bars = mc.histogram.map((b, i) => '<rect class="' + (b.from < 0 ? "hist-loss" : "hist-gain") + '" x="' + (i * w + 1).toFixed(1) + '" width="' + (w - 2).toFixed(1) +
      '" y="' + (100 - (b.count / max) * 100).toFixed(1) + '" height="' + ((b.count / max) * 100).toFixed(1) + '"/>').join("");
    return '<div class="lab-block"><h3>견고성 <small>몬테카를로 ' + mc.runs.toLocaleString("ko-KR") + "회 · 거래 순서를 섞어 다시 뽑기</small></h3>" +
      '<svg class="lab-hist" viewBox="0 0 800 100" preserveAspectRatio="none" role="img" aria-label="최종 수익률 분포">' + bars + "</svg>" +
      dataRows(["", "하위 5%", "중앙", "상위 5%"], [["최종 수익률", pct(mc.returnPct.p5), pct(mc.returnPct.p50), pct(mc.returnPct.p95)],
        ["최대 낙폭", pct(mc.maxDrawdownPct.p5), pct(mc.maxDrawdownPct.p50), pct(mc.maxDrawdownPct.p95)]]) +
      '<p class="meta">손실로 끝난 경우 ' + num(mc.lossProbabilityPct, 1) + "%</p></div>";
  }
  // 다음에 할 일: one action sentence from the server, on the result card and on each library card.
  const nextNames = { signal: "켜 볼 만함", watch: "지켜보기", retest: "다시 테스트", improve: "고치기", drop: "쓰지 않기", test: "테스트 먼저" };
  function nextLine(n) {
    return n ? '<p class="lab-next next-' + esc(n.action) + '"><span class="chip">' + esc(nextNames[n.action] ?? n.action) + "</span> " + esc(n.text) + "</p>" : "";
  }
  const lowGrade = (letter) => ["D", "E", "F"].includes(letter);
  // 해설: sentences the server computed from this card, then the model's review on request.
  function commentary(run) {
    const e = run.explanation, ai = run.aiCommentary;
    if (!e) return "";
    const list = (items, cls = "") => items?.length ? '<ul class="' + cls + '">' + items.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" : "";
    const aiPart = ai
      ? '<div class="lab-ai"><h3>AI 해설 <small>' + esc((ai.model === "example" ? "합성 계좌 예시" : ai.model) + " · " + new Date(ai.createdAt).toLocaleString("ko-KR", { hour12: false })) + "</small></h3>" +
        "<p>" + esc(ai.summary) + "</p>" +
        (ai.strengths?.length ? "<h4>강점</h4>" + list(ai.strengths) : "") + (ai.weaknesses?.length ? "<h4>약점</h4>" + list(ai.weaknesses) : "") +
        (ai.tryNext?.length ? "<h4>다음에 바꿔 볼 것</h4>" + list(ai.tryNext) : "") +
        '<button type="button" data-act="comment"' + (st.busy ? " disabled" : "") + ">" + (st.busy === "comment" ? "작성 중" : "AI 해설 다시 받기") + "</button></div>"
      : '<div class="lab-ai"><button type="button" class="primary" data-act="comment"' + (st.busy ? " disabled" : "") + ">" +
        (st.busy === "comment" ? "AI 해설 작성 중" : "AI 해설 받기") + '</button><span class="meta">결과 카드 요약만 OpenAI에 보내 한 번 호출합니다. 주문은 나가지 않습니다.</span></div>';
    return '<div class="lab-block lab-commentary tone-' + esc(e.tone) + '"><h3>해설 <small>이 결과 카드의 숫자로 계산</small></h3>' +
      '<p class="lab-verdict">' + esc(e.verdict) + "</p>" + nextLine(e.next) + list(e.points) + list(e.cautions, "lab-cautions") + aiPart + "</div>";
  }
  function result(run) {
    const m = run.metrics, a = run.assumptions, c = a.costs;
    const kpi = (label, value, cls = "") => '<div class="lab-kpi"><span class="meta">' + esc(label) + '</span><strong class="' + cls + '">' + esc(value) + "</strong></div>";
    const risk = [["샤프", num(m.sharpe)], ["소르티노", num(m.sortino)], ["칼마", num(m.calmar)], ["연율 변동성", pct(m.volatilityPct)], ["손익비(Profit factor)", num(m.profitFactor)],
      ["페이오프", num(m.payoff)], ["최대 연속 손실", m.maxLosingStreak + "회"], ["평균 보유", num(m.avgHoldBars, 1) + "거래일"], ["노출도", pct(m.exposurePct, 1)], ["최장 회복", m.longestRecoveryBars + "거래일"]];
    const trades = run.trades.slice().reverse();
    return '<section class="panel lab-result" id="labResult"><div class="panel-head"><h2>④ 결과 · ' + esc(run.name + " " + run.symbol) + ' <small>v' + run.version + "</small></h2>" +
      '<span class="meta">' + esc(run.from + " ~ " + run.to + " · " + run.bars + "거래일") + "</span></div>" +
      '<div class="lab-kpis">' + kpi("총수익률", pct(m.totalReturnPct), tone(m.totalReturnPct)) + kpi("CAGR", pct(m.cagrPct), tone(m.cagrPct)) +
      kpi("최대 낙폭", pct(m.maxDrawdownPct), "down") + kpi("승률", m.winRatePct == null ? "—" : num(m.winRatePct, 1) + "%") + kpi("매매 횟수", m.trades + "회") +
      kpi("단순 보유 대비", pct(m.excessPct), tone(m.excessPct)) + "</div>" +
      '<p class="meta">시작 자금 ' + num(a.capital, 0) + (run.market === "KR" ? "원" : " USD") + (a.schedule ? " · 정기 매수 " + esc(a.schedule) : " · 1회 " + a.positionPct + "% 투입") + " · " + esc(a.fill) +
      " · 매수 " + c.buyPct + "% · 매도 " + c.sellPct + "% · 매도세 " + c.sellTaxPct + "% · 슬리피지 " + c.slippagePct + "% · 단순 보유 " + pct(m.buyHoldPct) + "</p>" +
      grade(run.grade) + commentary(run) +
      '<details class="lab-block"><summary>위험 조정 지표</summary>' + dataRows(["지표", "값"], risk.map(([k, v]) => [esc(k), esc(v)])) + "</details>" +
      charts(run) + monte(run.monteCarlo) +
      '<div class="lab-block"><h3>구간별 <small>같은 길이 4구간 · 검증 구간은 ' + esc(run.grade.split) + "부터</small></h3>" +
      dataRows(["구간", "전략", "단순 보유"], run.grade.quarters.map((q) => [esc(q.from + " ~ " + q.to), '<span class="' + tone(q.returnPct) + '">' + pct(q.returnPct) + "</span>", pct(q.holdPct)])) + "</div>" +
      '<div class="lab-block"><h3>어디서 통하나 <small>진입 시점 장세(60일선 위치·기울기) 기준</small></h3>' +
      dataRows(["장세", "거래", "승률", "평균 수익"], run.regimes.map((r) => [regimeNames[r.regime], r.trades + "회", r.winRatePct == null ? "—" : num(r.winRatePct, 1) + "%",
        '<span class="' + tone(r.avgReturnPct) + '">' + pct(r.avgReturnPct) + "</span>"])) + "</div>" +
      '<div class="lab-block"><h3>다른 종목에도 <small>같은 규칙 · 시가총액 상위 ' + run.others.length + "종목</small></h3>" +
      (run.others.length ? dataRows(["종목", "전략", "단순 보유", "거래", "최대 낙폭"], run.others.map((o) => [esc(o.name), '<span class="' + tone(o.totalReturnPct) + '">' + pct(o.totalReturnPct) + "</span>",
        pct(o.buyHoldPct), o.trades + "회", pct(o.maxDrawdownPct)])) : note("비교할 종목의 일봉이 아직 부족합니다.")) + "</div>" +
      '<div class="lab-block"><div class="split"><h3>거래 목록 <small>' + trades.length + "건</small></h3>" + (trades.length ? '<button type="button" data-act="csv">CSV 내려받기</button>' : "") + "</div>" +
      (trades.length ? dataRows(["진입", "진입가", "청산", "청산가", "수익률", "사유"], trades.slice(0, 50).map((t) => [esc(t.entryDay), num(t.entryPrice), esc(t.exitDay), num(t.exitPrice),
        '<span class="' + tone(t.returnPct) + '">' + pct(t.returnPct) + "</span>", reasonNames[t.reason] ?? t.reason])) : note("이 기간에 조건을 만족한 매매가 없습니다.")) + "</div>" +
      signalBlock(run) +
      adoptBlock() + scoreBlock() + proposalBlock() + "</section>";
  }
  // 시그널로 켜기 follows the grade: A~C get the primary button, D·E·F only a plain one behind an explicit risk check.
  function signalBlock(run) {
    // 정기 매수 is the owner's own plan: its grade is shown but does not gate switching it on or adopting it.
    const sched = !!st.draft?.rules?.schedule, low = lowGrade(run.grade.letter) && !sched, on = st.draft?.status === "signal";
    const ready = !low || st.lowOk;
    return '<div class="lab-block"><h3>시그널로 켜기</h3><p class="meta">' + (sched
      ? "켜면 정기 매수일마다 시그널 화면에 매수 제안을 올립니다. 아래에서 채택하면 전략 예산 안에서 정해진 날 개장 때 자동으로 삽니다. 정기 매수는 신뢰도 등급과 관계없이 켤 수 있습니다."
      : "시그널을 켜면 장 마감 뒤 일봉으로 조건을 검사합니다. 시그널 화면에서 직접 채택하거나, 아래에서 전략을 자동으로 채택해 건별 승인 없이 주문 후보를 만들 수 있습니다.") + "</p>" +
      (low && !on ? '<p class="status-note">신뢰도 ' + esc(run.grade.letter) + " 결과입니다. 검증 항목 다수를 통과하지 못해 실제 신호도 맞지 않을 가능성이 큽니다.</p>" +
        '<label class="lab-check"><input type="checkbox" id="labLowOk"' + (st.lowOk ? " checked" : "") + "> 위험을 이해했고 그래도 켭니다</label>" : "") +
      '<div class="controls"><label>종목 코드(쉼표로 구분, 최대 30개)<input id="labSignalSymbols" value="' + esc(st.signalSymbols ?? run.symbol) + '"></label>' +
      (on ? "" : '<button type="button"' + (low ? "" : ' class="primary"') + ' data-act="signalOn"' + (st.busy || !ready ? " disabled" : "") + ">" + (low ? "그래도 시그널로 켜기" : "시그널로 켜기") + "</button>") +
      (on ? '<button type="button" data-act="signalOff">시그널 끄기</button>' : "") + "</div></div>";
  }
  // 채택 → 자동매매 (4단계): mode, strategy budget and max positions. Orders still pass the one gate and the 위임 한도.
  const modeNames = { auto: "자동", alert: "알림" };
  function adoptBlock() {
    const d = st.draft;
    if (!d?.id) return "";
    const a = d.allocation, info = st.adopt, used = info?.allocations?.used?.[st.market ?? d.rules?.market] ?? 0;
    const form = st.adoptForm ?? { mode: a?.mode ?? "alert", budgetPct: a?.budgetPct ?? Math.min(20, Math.max(0, 100 - used)), maxPositions: a?.maxPositions ?? 5 };
    const block = info?.block;
    const head = a ? '<p><span class="chip rec-chip">채택됨</span> ' + esc(modeNames[a.mode] + " · 예산 " + a.budgetPct + "% · 동시 보유 최대 " + a.maxPositions + "종목") + "</p>"
      : '<p class="meta">채택하면 장 마감 뒤 이 전략의 신호가 매매 의도가 됩니다. 자동은 위임 한도 안에서 건별 승인 없이 주문 후보가 되고, 알림은 제안 카드로만 올라옵니다.</p>';
    const sel = '<select id="adoptMode">' + ["alert", "auto"].map((m) => '<option value="' + m + '"' + (form.mode === m ? " selected" : "") + ">" + modeNames[m] + "</option>").join("") + "</select>";
    return '<div class="lab-block"><h3>채택 → 자동매매 <small>같은 시장 채택 예산 ' + num(used, 0) + "% 사용 중</small></h3>" + head +
      (block && !a ? '<p class="status-note">' + esc(block) + "</p>" : "") +
      '<div class="controls"><label>실행 방식' + sel + '</label><label>전략 예산 %(계좌 평가액 대비)<input id="adoptBudget" type="number" min="1" max="100" value="' + esc(form.budgetPct) + '"></label>' +
      '<label>동시 보유 종목 수<input id="adoptMax" type="number" min="1" max="30" value="' + esc(form.maxPositions) + '"></label>' +
      '<button type="button"' + (block ? "" : ' class="primary"') + ' data-act="adopt"' + (st.busy || block ? " disabled" : "") + ">" + (a ? "조건 바꾸기" : "채택하기") + "</button>" +
      (a ? '<button type="button" data-act="unadopt"' + (st.busy ? " disabled" : "") + ">채택 해제</button>" : "") + "</div></div>";
  }
  // 피드백 v1b 주간 리뷰: proposals wait for the owner; approving one saves a new version.
  const proposalNames = { pending: "승인 대기", approved: "승인됨", rejected: "거절", stale: "지난 제안" };
  function proposalBlock() {
    if (!st.draft?.id) return "";
    const list = st.draft.proposals ?? [];
    const cards = list.slice(0, 3).map((p) => {
      const c = p.current, n = p.proposed;
      const row = (label, a, b) => [esc(label), a, b];
      return '<div class="proposal proposal-' + esc(p.status) + '"><div class="split"><strong>' + esc(p.week) + " · v" + p.baseVersion + " 수정안 <small>" +
        (p.trigger === "owner" ? "직접 요청" : "정기 리뷰") + " · " + esc(p.model === "example" ? "예시 규칙" : p.model) + "</small></strong>" +
        '<span class="chip score-chip">' + esc(proposalNames[p.status] ?? p.status) + "</span></div>" +
        "<ul>" + p.changes.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" + '<p class="meta">' + esc(p.rationale) + "</p>" +
        dataRows(["같은 조건 백테스트 · " + esc(p.symbol), "현재 v" + p.baseVersion, "수정안"], [
          row("등급", esc(c.grade + " (" + c.score + ")"), esc(n.grade + " (" + n.score + ")")),
          row("총수익률", '<span class="' + tone(c.totalReturnPct) + '">' + pct(c.totalReturnPct) + "</span>", '<span class="' + tone(n.totalReturnPct) + '">' + pct(n.totalReturnPct) + "</span>"),
          row("최대 낙폭", pct(c.maxDrawdownPct), pct(n.maxDrawdownPct)),
          row("승률", c.winRatePct == null ? "—" : num(c.winRatePct, 1) + "%", n.winRatePct == null ? "—" : num(n.winRatePct, 1) + "%"),
          row("매매 횟수", c.trades + "회", n.trades + "회"),
        ]) +
        (p.status === "pending" ? '<div class="controls"><button type="button" class="primary" data-proposal="' + esc(p.id) + '" data-decision="approve"' + (st.busy ? " disabled" : "") +
          ">승인하고 v" + (p.baseVersion + 1) + " 만들기</button>" + '<button type="button" data-proposal="' + esc(p.id) + '" data-decision="reject"' + (st.busy ? " disabled" : "") + ">거절</button></div>"
          : p.status === "approved" ? note("v" + p.newVersion + "으로 저장했습니다. 이전 버전과 기록은 남아 있습니다.") : "") + "</div>";
    }).join("");
    return '<div class="lab-block"><div class="split"><h3>주간 리뷰 <small>매주 마지막 거래일 장 마감 뒤 · 승인해야 적용</small></h3>' +
      '<button type="button" data-act="review"' + (st.busy ? " disabled" : "") + ">" + (st.busy === "review" ? "리뷰 중…" : "지금 리뷰 받기") + "</button></div>" +
      (st.reviewMessage ? note(st.reviewMessage) : "") +
      (cards || note("아직 제안이 없습니다. 성적표가 표본 부족을 벗어난 전략만 정기 리뷰합니다.")) + "</div>";
  }
  // 누적 비교: running average of the version's scored buy signals over its own backtest range for the same sample size.
  function pathChart(d) {
    const path = d.path ?? [];
    if (path.length < 2) return "";
    const w = 800, h = 180, last = path.at(-1), banded = path.filter((p) => p.p5Pct != null);
    const values = path.flatMap((p) => [p.avgPct, p.p5Pct, p.p50Pct]).filter((v) => v != null).concat(0);
    let min = Math.min(...values), max = Math.max(...values);
    const pad = (max - min || 1) * 0.08; min -= pad; max += pad;
    const x = (n) => ((n - path[0].n) / Math.max(1, last.n - path[0].n)) * w, y = (v) => (h - ((v - min) / (max - min)) * h).toFixed(1);
    const line = (rows, key, cls) => rows.length > 1 ? '<polyline class="' + cls + '" points="' + rows.map((p) => x(p.n).toFixed(1) + "," + y(p[key])).join(" ") + '"/>' : "";
    const band = banded.length > 1 ? '<polygon class="score-band" points="' + banded.map((p) => x(p.n).toFixed(1) + "," + y(p.p50Pct)).join(" ") + " " +
      banded.slice().reverse().map((p) => x(p.n).toFixed(1) + "," + y(p.p5Pct)).join(" ") + '"/>' : "";
    const rule = last.n >= d.minSample && path[0].n < d.minSample ? '<line class="score-rule" x1="' + x(d.minSample).toFixed(1) + '" x2="' + x(d.minSample).toFixed(1) + '" y1="0" y2="' + h + '"/>' : "";
    const dot = '<circle class="score-dot" cx="' + x(last.n).toFixed(1) + '" cy="' + y(last.avgPct) + '" r="4"/>';
    const label = "시그널 " + last.n + "건 누적 평균 " + pct(last.avgPct) + (last.p5Pct != null ? ", 백테스트 같은 표본 하위 5% " + pct(last.p5Pct) + " · 중앙 " + pct(last.p50Pct) : "");
    return '<h3>누적 비교 <small><span class="mint">━ 실전 평균</span> · <span class="gold">▒ 백테스트 하위 5~50%</span> · <span class="meta">┅ 하위 25%</span></small></h3>' +
      '<svg class="lab-chart score-path" viewBox="0 -8 800 196" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' +
      '<line class="score-zero" x1="0" x2="' + w + '" y1="' + y(0) + '" y2="' + y(0) + '"/>' + band + rule +
      line(banded, "p25Pct", "score-p25") + line(path, "avgPct", "score-live") + dot + "</svg>" +
      '<div class="split meta"><span>' + esc(path[0].n + "건째" + (path[0].day ? " · " + path[0].day : "")) + "</span>" +
      (rule ? "<span>세로선: 규칙 적용 " + d.minSample + "건</span>" : "") +
      "<span>" + esc(last.n + "건째" + (last.day ? " · " + last.day : "")) + "</span></div>" +
      note("선이 금색 범위 아래로 내려가면 백테스트가 그 표본 수에서 거의 내지 않던 성적입니다. " + d.minSample + "건부터 범위 하위 5% 아래면 서버가 시그널을 멈춥니다.");
  }
  // 피드백 v1: the server's 성적표 for the newest version that has signals.
  const scoreNames = { insufficient: "표본 부족", ok: "정상", watch: "주의", stop: "정지 기준" };
  function scoreBlock() {
    const paused = st.draft?.pausedReason ? '<p class="status-note" role="alert">' + esc(st.draft.pausedReason) + " · 다시 켜면 오늘부터 새 기준으로 판단합니다.</p>" : "";
    const k = st.draft?.scorecards?.[0];
    if (!k) return '<div class="lab-block"><h3>실전 비교</h3>' + paused + note("시그널로 켜면 장 마감 뒤 모든 시그널(채택하지 않은 것 포함)의 1·5·20거래일 뒤 수익을 채점해 이 결과와 나란히 보여 줍니다.") + "</div>";
    const d = k.data, sg = d.signals, dc = d.decisions, e = d.expected, f = d.fills;
    const kpi = (label, value, cls = "") => '<div class="lab-kpi"><span class="meta">' + esc(label) + '</span><strong class="' + cls + '">' + esc(value) + "</strong></div>";
    const rate = (v) => (v == null ? "—" : num(v, 1) + "%");
    return '<div class="lab-block"><div class="split"><h3>실전 비교 <small>v' + k.version + " · " + esc(k.day) + " 계산 · " + d.horizon + "거래일 뒤 기준</small></h3>" +
      '<span class="chip score-chip score-' + esc(k.status) + '">' + esc(scoreNames[k.status] ?? k.status) + "</span></div>" + paused +
      '<p class="meta">' + esc(d.reason) + "</p>" +
      '<div class="lab-kpis">' + kpi("채점한 매수 시그널", sg.scored + "/" + d.minSample + "건") + kpi("평균 수익", pct(sg.avgPct), tone(sg.avgPct)) + kpi("적중률", rate(sg.hitPct)) +
      kpi("채택률", rate(dc.adoptRatePct)) + kpi("체결률", rate(f.filledPct)) + kpi("지정가 대비 체결", pct(f.slippagePct)) + "</div>" +
      dataRows(["항목", "실전 시그널", "백테스트 기대"], [
        ["평균 수익(매수)", '<span class="' + tone(sg.avgPct) + '">' + pct(sg.avgPct) + "</span>", e ? pct(e.avgTradePct) + " / 거래" : "—"],
        ["적중률·승률", rate(sg.hitPct), e ? rate(e.winRatePct) : "—"],
        ["같은 표본의 하위 5% · 25%", "—", e?.p5Pct != null ? pct(e.p5Pct) + " · " + pct(e.p25Pct) : "표본 " + d.minSample + "건부터"],
        ["1 · 5 · 20거래일 평균(매수·매도)", pct(sg.avg1dPct) + " · " + pct(sg.avg5dPct) + " · " + pct(sg.avg20dPct), e ? esc(e.symbol) + " · 등급 " + esc(e.grade ?? "—") + " · " + e.trades + "거래" : "백테스트 없음"],
      ]) + pathChart(d) +
      '<p class="meta">채택 ' + dc.adopted + " · 거절 " + dc.rejected + " · 만료 " + dc.expired + " · 대기 " + dc.open +
      (dc.adoptedAvgPct != null || dc.rejectedAvgPct != null ? " · 채택한 것 " + pct(dc.adoptedAvgPct) + ", 거절한 것 " + pct(dc.rejectedAvgPct) : "") + "</p>" +
      (dc.reasons.length ? '<p class="meta">거절 이유 ' + dc.reasons.map((r) => esc(r.label) + " " + num(r.pct, 0) + "%").join(" · ") + "</p>" : "") +
      note("채택 여부와 상관없이 시그널 기준가 대비 수익(매도는 하락 회피가 +). 기대 범위 하위 5% 아래로 처음 내려가면 서버가 시그널을 멈춥니다.") + "</div>";
  }

  // ---------- library ----------
  function library() {
    if (!st.list) return '<section class="panel">' + note("전략 보관함을 불러오는 중입니다.") + "</section>";
    const f = st.filter;
    const gradeOk = { "": () => true, ab: (s) => s.grade === "A" || s.grade === "B", c: (s) => s.grade === "C", low: (s) => lowGrade(s.grade), none: (s) => !s.grade }[f.grade];
    let items = st.list.filter((s) => (!f.market || s.market === f.market) && (f.status ? s.status === f.status : s.status !== "archived") &&
      (!f.kind || s.kind === f.kind) && gradeOk(s));
    const key = { recent: (s) => -Date.parse(s.updatedAt), grade: (s) => -(s.score ?? -1), ret: (s) => -(s.summary?.totalReturnPct ?? -1e9), dd: (s) => -(s.summary?.maxDrawdownPct ?? -1e9) }[st.sort];
    items = items.slice().sort((a, b) => (b.pinned - a.pinned) || key(a) - key(b));
    const sel = (id, options, cur) => '<select id="' + id + '">' + options.map(([v, l]) => '<option value="' + v + '"' + (v === cur ? " selected" : "") + ">" + esc(l) + "</option>").join("") + "</select>";
    const rec = (r) => !r ? "" : '<p class="meta"><span class="chip rec-chip' + (r.status === "demoted" ? " demoted" : "") + '">' + (r.status === "demoted" ? "추천 해제" : "추천") + "</span> " +
      esc(r.basket ?? "") + (r.validatePct != null ? " · 검증 " + '<span class="' + tone(r.validatePct) + '">' + pct(r.validatePct) + "</span> (보유 " + pct(r.holdPct) + ")" : "") +
      (r.trades != null ? " · " + r.trades + "회" : "") + "</p>";
    const cards = items.map((s) => '<article class="lab-card"><div class="split"><strong>' + (s.pinned ? "📌 " : "") + esc(s.name) + "</strong>" +
      (s.grade ? '<span class="grade-badge small grade-' + esc(s.grade) + '">' + esc(s.grade) + "</span>" : "") + "</div>" + rec(s.recommend) +
      '<p class="meta">' + esc((s.market === "KR" ? "국내" : "미국") + " · 일봉 · v" + s.version + " · " + (sourceNames[s.source] ?? s.source) + " · " + (statusNames[s.status] ?? s.status)) +
      (s.scoreStatus ? ' <span class="chip score-chip score-' + esc(s.scoreStatus) + '">' + esc(scoreNames[s.scoreStatus] ?? s.scoreStatus) + "</span>" : "") + "</p>" +
      (s.allocation ? '<p class="meta"><span class="chip rec-chip">채택 · ' + esc(modeNames[s.allocation.mode] + " · 예산 " + Number(s.allocation.budgetPct) + "%") + "</span></p>" : "") +
      (s.pendingProposals ? '<p class="meta"><span class="chip score-chip score-watch">수정 제안 ' + s.pendingProposals + "건</span></p>" : "") +
      (s.pausedReason ? '<p class="meta down">' + esc(s.pausedReason) + "</p>" : "") +
      (s.summary ? '<p>' + esc(s.summary.name ?? s.symbol) + ' <span class="' + tone(s.summary.totalReturnPct) + '">' + pct(s.summary.totalReturnPct) + '</span> <span class="meta">낙폭 ' + pct(s.summary.maxDrawdownPct) +
        " · " + s.summary.trades + "회</span></p>" : s.recommend ? "" : note("아직 백테스트 전")) + nextLine(s.next) +
      '<div class="controls"><button type="button" data-open="' + esc(s.id) + '" data-run="' + esc(s.runId ?? "") + '">열기</button>' +
      '<button type="button" data-pin="' + esc(s.id) + '" data-value="' + !s.pinned + '">' + (s.pinned ? "고정 해제" : "고정") + "</button>" +
      '<button type="button" data-status="' + esc(s.id) + '" data-value="' + (s.status === "archived" ? "verified" : "archived") + '">' + (s.status === "archived" ? "꺼내기" : "보관") + "</button></div></article>").join("");
    return '<section class="panel"><div class="panel-head"><h2>전략 보관함 <small>' + items.length + "개</small></h2>" +
      '<div class="controls">' + sel("libKind", [["", "추천 + 내 전략"], ["recommended", "추천"], ["mine", "내 전략"]], f.kind) +
      sel("libGrade", [["", "모든 신뢰도"], ["ab", "A·B"], ["c", "C"], ["low", "D 이하"], ["none", "백테스트 전"]], f.grade) + sel("libMarket", [["", "전체 시장"], ["KR", "국내"], ["US", "미국"]], f.market) +
      sel("libStatus", [["", "보관 제외"], ["draft", "초안"], ["verified", "검증됨"], ["signal", "시그널 켜짐"], ["paused", "정지"], ["archived", "보관"]], f.status) +
      sel("libSort", [["recent", "최근"], ["grade", "신뢰도"], ["ret", "수익률"], ["dd", "낙폭 낮은 순"]], st.sort) +
      '<button type="button" data-act="new">새 전략</button></div></div>' +
      (items.length ? '<div class="lab-cards">' + cards + "</div>" : note("저장된 전략이 없습니다. 전략 만들기에서 시작하세요.")) + "</section>";
  }

  function draw() {
    if (root.hidden) return;
    const error = st.error ? '<p class="status-note" role="alert">' + esc(st.error) + "</p>" : "";
    root.innerHTML = st.page === "library" ? error + library() : intro() + error + confirmCard() + (st.run ? result(st.run) : st.draft?.id ? '<section class="panel">' + adoptBlock() + "</section>" : "");
  }
  function read() {
    const v = (id) => document.getElementById(id)?.value;
    if (v("labPrompt") != null) st.prompt = v("labPrompt");
    if (st.draft && v("labName") != null) st.draft.name = v("labName");
    if (v("labSymbol") != null) st.symbol = v("labSymbol").trim().toUpperCase();
    if (v("labYears") != null) st.years = v("labYears");
    if (v("labTest") != null) st.testShare = v("labTest");
    if (v("labSignalSymbols") != null) st.signalSymbols = v("labSignalSymbols");
    if (st.json != null && v("labJson") != null) st.json = v("labJson");
  }
  async function act(name, fn) {
    const mine = ++visit;
    st.busy = name; st.error = ""; draw();
    try { await fn(); } catch (e) { if (mine === visit) st.error = e.message || "요청 실패"; }
    if (mine === visit) { st.busy = ""; draw(); }
    return mine === visit;
  }
  async function reloadDraft() {
    const s = await request("/api/strategies/" + st.draft.id);
    Object.assign(st.draft, { version: s.version, rules: s.rules, prompt: s.prompt, saved: JSON.stringify(s.rules), status: s.status,
      scorecards: s.scorecards ?? [], pausedReason: s.pausedReason ?? null, proposals: s.proposals ?? [] });
    st.prompt = s.prompt;
  }
  async function loadList() { st.list = (await request("/api/strategies")).items; }
  // The open JSON editor shows what the fields just changed, so 'JSON 적용' never brings back the old values. Focus stays in the field.
  function syncJson() {
    if (st.json == null) return;
    st.json = JSON.stringify(st.draft.rules, null, 2);
    const box = document.getElementById("labJson");
    if (box) box.value = st.json;
  }
  root.addEventListener("input", (e) => {
    if (e.target.dataset.schedule && st.draft?.rules.schedule) {
      const k = e.target.dataset.schedule, v = e.target.value.trim();
      const plan = st.draft.rules.schedule;
      // One size only: editing the amount drops a stale shares key (and the other way round).
      st.draft.rules.schedule = k === "every" ? { ...plan, every: v } : { every: plan.every, [k]: v === "" ? null : Number(v) };
      syncJson();
      return;
    }
    if (e.target.dataset.limit && st.draft) {
      const v = e.target.value.trim(); st.draft.rules[e.target.dataset.limit] = v === "" ? null : Number(v);
      syncJson();
      return;
    }
    read();
  });
  root.addEventListener("change", (e) => {
    if (e.target.id === "libMarket") st.filter.market = e.target.value;
    else if (e.target.id === "libStatus") st.filter.status = e.target.value;
    else if (e.target.id === "libSort") st.sort = e.target.value;
    else if (e.target.id === "libKind") st.filter.kind = e.target.value;
    else if (e.target.id === "libGrade") st.filter.grade = e.target.value;
    else if (e.target.id === "labLowOk") st.lowOk = e.target.checked;
    else if (e.target.id === "adoptMode") { st.adoptForm = { ...adoptValues(), mode: e.target.value }; }
    else return;
    draw();
  });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    read();
    if (b.dataset.template) { const t = st.templates[Number(b.dataset.template)]; st.prompt = t.prompt; draw(); document.getElementById("labPrompt")?.focus(); return; }
    if (b.dataset.market) { st.market = b.dataset.market; draw(); return; }
    if (b.dataset.open) { openStrategy(b.dataset.open, b.dataset.run); return; }
    if (b.dataset.pin || b.dataset.status) {
      const id = b.dataset.pin || b.dataset.status, body = b.dataset.pin ? { pinned: b.dataset.value === "true" } : { status: b.dataset.value };
      void act("update", async () => { await request("/api/strategies/" + id, body); await loadList(); });
      return;
    }
    if (b.dataset.proposal && st.draft?.id) {
      void act("proposal", async () => {
        const r = await request("/api/strategies/proposals/" + b.dataset.proposal, { decision: b.dataset.decision });
        await reloadDraft();
        st.reviewMessage = r.status === "approved" ? "v" + r.version + " 버전을 만들었습니다. 새 버전으로 백테스트를 다시 실행해 확인하세요." : "제안을 거절했습니다.";
      });
      return;
    }
    const name = b.dataset.act;
    if (name === "review" && st.draft?.id) {
      void act("review", async () => { const r = await request("/api/strategies/" + st.draft.id + "/review", {}); await reloadDraft(); st.reviewMessage = r.message; });
      return;
    }
    if (name === "comment" && st.run?.id) {
      const run = st.run;
      void act("comment", async () => { const ai = await request("/api/backtests/" + run.id + "/commentary", {}); if (st.run?.id === run.id) st.run.aiCommentary = ai; });
      return;
    }
    if (name === "new") { st.draft = null; st.run = null; st.prompt = ""; st.json = null; navigate("lab"); return; }
    if (name === "json") { st.json = st.json == null ? JSON.stringify(st.draft.rules, null, 2) : null; draw(); return; }
    if (name === "applyJson") {
      try { const rules = JSON.parse(st.json); st.draft.rules = rules; st.error = ""; } catch { st.error = "JSON 형식이 올바르지 않습니다."; }
      draw(); return;
    }
    if (name === "parse") {
      void act("parse", async () => {
        const out = await request("/api/strategies/parse", { prompt: st.prompt, market: st.market });
        st.draft = { name: out.name, rules: out.rules, prompt: st.prompt, questions: out.questions, summary: out.summary, model: out.model };
        st.run = null; st.json = null; st.symbol = "";
      });
      return;
    }
    if (name === "run") {
      void act("run", async () => {
        const d = st.draft;
        if (!d.id) {
          const s = await request("/api/strategies", { name: d.name, market: d.rules.market, prompt: st.prompt, rules: d.rules, source: d.model && d.model !== "template" ? "ai" : "owner" });
          Object.assign(d, { id: s.id, version: s.version, saved: JSON.stringify(s.rules) });
        } else {
          const changed = JSON.stringify(d.rules) !== d.saved || st.prompt !== d.prompt;
          const s = await request("/api/strategies/" + d.id, changed ? { name: d.name, rules: d.rules, prompt: st.prompt, expectedVersion: d.version } : { name: d.name });
          Object.assign(d, { version: s.version, saved: JSON.stringify(s.rules), prompt: s.prompt });
        }
        st.lowOk = false;
        st.run = await request("/api/backtests", { strategyId: d.id, symbol: st.symbol || (d.rules.market === "KR" ? "005930" : "AAPL"), years: Number(st.years), testShare: Number(st.testShare) });
        d.questions = [];
      }).then((ok) => { if (ok && st.run) document.getElementById("labResult")?.scrollIntoView({ behavior: "smooth", block: "start" }); });
      return;
    }
    if ((name === "adopt" || name === "unadopt") && st.draft?.id) {
      const v = adoptValues();
      void act("adopt", async () => {
        const out = await request("/api/strategies/" + st.draft.id + "/adoption", name === "adopt" ? v : { remove: true });
        st.draft.allocation = name === "adopt" ? out.allocation : null;
        st.adoptForm = null;
        st.adopt = await request("/api/strategies/" + st.draft.id + "/adoption");
      });
      return;
    }
    if ((name === "signalOn" || name === "signalOff") && st.draft?.id) {
      const symbols = (st.signalSymbols ?? st.run?.symbol ?? "").split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
      void act("signal", async () => {
        const s = await request("/api/strategies/" + st.draft.id, name === "signalOn" ? { status: "signal", signalSymbols: symbols, confirmLowGrade: !!st.lowOk } : { status: "paused" });
        st.draft.status = s.status; st.draft.pausedReason = s.pausedReason ?? null;
        if (name === "signalOn") navigate("signals");
      });
      return;
    }
    if (name === "csv" && st.run) {
      const rows = [["entryDay", "entryPrice", "exitDay", "exitPrice", "quantity", "returnPct", "pnl", "reason"],
        ...st.run.trades.map((t) => [t.entryDay, t.entryPrice, t.exitDay, t.exitPrice, t.quantity, t.returnPct.toFixed(4), t.pnl.toFixed(2), t.reason])];
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["﻿" + rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" }));
      a.download = "backtest-" + st.run.symbol + "-v" + st.run.version + ".csv";
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  });
  /** Opens a saved strategy in 전략 만들기 (also used by 추천 전략). */
  function adoptValues() {
    const v = (id) => document.getElementById(id)?.value;
    return { mode: v("adoptMode") ?? "alert", budgetPct: Number(v("adoptBudget")), maxPositions: Number(v("adoptMax")) };
  }
  function openStrategy(id, runId) {
      void act("open", async () => {
        const s = await request("/api/strategies/" + id);
        st.draft = { id: s.id, version: s.version, name: s.name, rules: s.rules, prompt: s.prompt, saved: JSON.stringify(s.rules), questions: [], status: s.status,
          scorecards: s.scorecards ?? [], pausedReason: s.pausedReason ?? null, proposals: s.proposals ?? [], allocation: s.allocation ?? null };
        st.adopt = await request("/api/strategies/" + id + "/adoption"); st.adoptForm = null;
        st.reviewMessage = "";
        st.signalSymbols = s.signalSymbols?.length ? s.signalSymbols.join(", ") : null;
        st.prompt = s.prompt; st.market = s.market; st.json = null;
        st.lowOk = false;
        st.run = runId ? await request("/api/backtests/" + runId) : null;
        if (st.run) { st.symbol = st.run.symbol; }
        st.page = "lab"; navigate("lab");
      });
  }
  async function open(page) {
    st.page = page;
    draw();
    if (!st.templates) request("/api/strategies/templates").then((x) => { st.templates = x.items; draw(); }).catch(() => {});
    if (page === "library") { const mine = ++visit; try { await loadList(); } catch (e) { st.error = e.message; } if (mine === visit) draw(); }
  }
  function reset() { visit++; st = fresh(); root.innerHTML = ""; }
  return { open, reset, openStrategy };
})();
