"use strict";

const strategyEditor = (() => {
  const root = document.getElementById("strategy");
  const form = document.getElementById("strategyForm");
  const fields = document.getElementById("strategyFields");
  const version = document.getElementById("strategyVersion");
  const message = document.getElementById("strategyMessage");
  const reload = document.getElementById("strategyReload");
  const previewBox = document.getElementById("strategyPreview");
  const testBox = document.getElementById("strategyTestResult");
  const testHelp = document.getElementById("strategyTestHelp");
  const testButton = form.querySelector('button[value="test"]');
  const save = form.querySelector('button[value="save"]');
  const marketButtons = root.querySelectorAll("[data-strategy-market]");
  const ruleBox = document.getElementById("strategyRules");
  const addRule = document.getElementById("strategyAddRule");
  const scoring = document.getElementById("strategyScoring");
  const weightsBox = document.getElementById("strategyWeights");
  const scoreStatus = document.getElementById("strategyScoreStatus");
  const defaults = {
    weights: {liquidity: 30, size: 15, financial: 15, trend: 15, stability: 15, news: 10},
    lookback: 20, newsDays: 7,
  };
  const factors = Object.keys(defaults.weights);
  const labels = {liquidity: "거래대금", size: "기업 규모", financial: "재무 체력", trend: "추세", stability: "낮은 변동성", news: "뉴스"};
  const ruleFields = {
    close: "최근 종가", previousClose: "직전 종가", changePct: "등락률 (%)",
    absChangePct: "등락 폭 (%)", volume: "거래량 (주)", tradedValue: "추정 거래대금 (종가 × 거래량)", heldQty: "보유 수량 (주)",
  };
  const operators = {gt: "초과 (>)", gte: "이상 (≥)", lt: "미만 (<)", lte: "이하 (≤)", eq: "같음 (=)"};
  const keys = ["limit", "ranking", "preferHeld", "maxAgeDays", "minChangePct", "maxChangePct", "minVolume", "ruleMatch", "prompt", "considerations"];
  let market = "KR";
  let states = new Map();
  let marketVisit = 0;

  function restoreScoring(value = defaults) {
    const descriptions = {
      liquidity: "종가 × 거래량의 일평균",
      size: market === "KR" ? "국내 시가총액" : "미국 연간 재무제표 총자산",
      financial: "재무제표 기반 종합 점수", trend: "기간 수익률이 높은 순",
      stability: "일별 수익률의 표준편차가 낮은 순", news: "사용이 허용된 SBH 관련 기사 수",
    };
    weightsBox.innerHTML = factors.map(key =>
      '<label><span>' + labels[key] + '<small>' + descriptions[key] + '</small></span>' +
      '<input type="number" min="0" max="100" required step="1" name="weight_' + key +
      '" aria-label="' + labels[key] + ' 가중치" value="' + esc(value.weights[key]) + '">' +
      '<input type="range" min="0" max="100" step="1" data-slider="'+key+'" aria-label="'+labels[key]+' 가중치 조절">'+
      '<output aria-label="' + labels[key] + ' 반영 비율"></output></label>',
    ).join("");
    for (const key of ["lookback", "newsDays"]) form.elements.namedItem(key).value = value[key];
    showWeights();
  }
  function readScoring() {
    return {
      weights: Object.fromEntries(factors.map(key => [key, form.elements.namedItem("weight_" + key).value])),
      lookback: form.elements.namedItem("lookback").value,
      newsDays: form.elements.namedItem("newsDays").value,
    };
  }
  function showWeights() {
    scoring.hidden = scoring.disabled = form.elements.namedItem("ranking").value !== "weighted";
    const inputs = [...weightsBox.querySelectorAll('input[type=number]')];
    inputs[0].setCustomValidity("");
    if (scoring.hidden) return;
    const sum = inputs.reduce((total, el) => total + el.valueAsNumber, 0);
    const valid = inputs.every(el => el.validity.valid);
    const error = !valid ? "각 가중치에 0~100 사이의 정수를 입력하세요." :
      sum === 0 ? "한 가지 이상에 1 이상의 가중치를 입력하세요." : "";
    if (valid) inputs[0].setCustomValidity(error);
    inputs.forEach(el => {
      const ratio = error ? 0 : el.valueAsNumber / sum * 100;
      el.parentElement.querySelector("input[type=range]").value = el.value;
      el.parentElement.querySelector("output").textContent = error ? "—" : ratio ? fmt(+ratio.toFixed(1)) + "%" : "제외";
    });
    scoreStatus.dataset.error = String(!!error);
    scoreStatus.textContent = error || "가중치 합계 " + fmt(sum) + " · " +
      inputs.filter(el => el.valueAsNumber > 0).length + "개 기준을 반영합니다.";
  }

  function init(m) {
    if (!states.has(m)) states.set(m, {
      saved: null, draft: null, dirty: false, pending: false,
      error: false, conflict: false, message: "", preview: null, test: null,
    });
    return states.get(m);
  }
  function readForm() {
    const raw = {};
    for (const key of keys) {
      const field = form.elements.namedItem(key);
      raw[key] = key === "preferHeld" ? field.checked : field.value;
    }
    raw.rules = [...ruleBox.children].map((row) => ({
      field: row.querySelector("[data-field]").value,
      op: row.querySelector("[data-op]").value,
      value: row.querySelector("input").value,
    }));
    raw.scoring = readScoring();
    return raw;
  }
  function ruleOptions(options, selected) {
    return Object.entries(options).map(([id, label]) =>
      '<option value="' + id + '"' + (id === selected ? " selected" : "") + '>' + esc(label) + '</option>',
    ).join("");
  }
  function drawRules(rules) {
    ruleBox.innerHTML = rules.map((r, i) =>
      '<div class="strategy-rule" role="group" aria-label="추가 조건 ' + (i + 1) + '">' +
        '<select data-field aria-label="조건 ' + (i + 1) + ' 지표">' + ruleOptions(ruleFields, r.field) + '</select>' +
        '<select data-op aria-label="조건 ' + (i + 1) + ' 비교">' + ruleOptions(operators, r.op) + '</select>' +
        '<input type="number" step="any" required aria-label="조건 ' + (i + 1) + ' 기준값" placeholder="기준값" value="' + esc(r.value) + '">' +
        '<button type="button" data-remove="' + i + '" aria-label="조건 ' + (i + 1) + ' 삭제">삭제</button></div>',
    ).join("");
    addRule.disabled = rules.length >= 16;
  }
  function restoreForm(values) {
    for (const key of keys) {
      const field = form.elements.namedItem(key);
      if (key === "preferHeld") field.checked = values[key];
      else field.value = values[key] ?? "";
      field.setCustomValidity("");
    }
    drawRules(values.rules);
    restoreScoring(values.scoring);
  }
  function draftSettings(raw) {
    return {
      ...(raw.ranking === "weighted" ? {scoring: {
        weights: Object.fromEntries(factors.map(key => [key, Number(raw.scoring.weights[key])])),
        lookback: Number(raw.scoring.lookback), newsDays: Number(raw.scoring.newsDays),
      }} : {}),
      limit: Number(raw.limit),
      ranking: raw.ranking,
      preferHeld: raw.preferHeld,
      maxAgeDays: Number(raw.maxAgeDays),
      minChangePct: raw.minChangePct === "" ? null : Number(raw.minChangePct),
      maxChangePct: raw.maxChangePct === "" ? null : Number(raw.maxChangePct),
      minVolume: raw.minVolume === "" ? null : Number(raw.minVolume),
      ruleMatch: raw.ruleMatch,
      rules: raw.rules.map((r) => ({...r, value: Number(r.value)})),
      prompt: raw.prompt,
      considerations: raw.considerations,
    };
  }
  function feedbackLine(f) {
    if (!f) return "지난 판단 성과 · 최근 90일 AI 판단 없음";
    const pct = (v, sign = true) => (v == null ? "미확인" : (sign && v > 0 ? "+" : "") + v + "%");
    return "지난 판단 성과(" + f.windowDays + "일) · " + f.all.count + "건 · 체결률 " + pct(f.all.fillRate, false) +
      " · 5거래일 평균 " + pct(f.all.avg5dPct) + " · 5거래일 적중 " + pct(f.all.hit5dPct, false);
  }
  function scoreDetails(selection) {
    if (!selection) return "—";
    return '<details class="strategy-score"><summary>' + fmt(selection.score) + '점</summary>' +
      factors.map(key => {
        const score = selection.factors[key];
        return '<span class="strategy-factor">' + labels[key] + '<b>' + (score == null ? '자료 없음' : fmt(score)) + '</b></span>';
      }).join("") + '</details>';
  }
  function scoreOverview(selection) {
    if (!selection) return "";
    return '<h3>선정 근거 · 필터 통과 ' + fmt(selection.eligible) + '종목</h3>' +
      note("각 기준에 자료가 있는 종목 수입니다. 종합 점수를 누르면 기준별 점수가 보입니다. 자료가 없는 항목은 중립인 50점으로 계산합니다.") +
      '<div class="strategy-coverage">' + factors.map(key =>
        '<span>' + labels[key] + '<b>' + fmt(selection.coverage[key]) + '종목</b></span>',
      ).join("") + '</div>';
  }
  function previewHtml(p) {
    const inputs = p.input.inputs;
    const weighted = !!p.input.selection;
    const power = p.input.buyingPower;
    const shares = n => n == null ? "미확인" : fmt(n) + "주";
    function buyingPowerCell(x) {
      if (p.market !== "US") return esc(fmt(x.estimatedCashShares));
      return "<strong>" + shares(x.brokerBuyableShares) + "</strong>" +
        "<small>환전 후 참고 " + shares(x.afterExchangeShares) + " · 달러만 " + shares(x.estimatedCashShares) + "</small>" +
        (x.buyingPowerCheckedAt ? "<small>" + esc(clock(x.buyingPowerCheckedAt)) + "</small>" : "");
    }
    const values = inputs.length ? dataRows(
      ["순위", "종목", ...(weighted ? ["종합 점수"] : []), "등락률", "거래량", "보유 수량", p.market === "US" ? "KIS 매수 가능" : "추정 매수 가능"],
      inputs.map((item, i) => [
        String(i + 1),
        esc(item.company) + " · " + esc(item.symbol) + (item.closeDay ? " · 종가 " + esc(item.closeDay) : "") +
          (item.risk ? " · 매수 제외(" + esc(item.risk.join(", ")) + ")" : ""),
        ...(weighted ? [scoreDetails(item.selection)] : []), esc(percent(item.changePct)),
        esc(fmt(item.volume)), esc(fmt(item.held)), buyingPowerCell(item),
      ]),
    ) : note("조건을 충족한 후보가 없습니다.");
    const provenance = p.fixture ? "검증용 합성 계좌" : "저장된 계좌·시장 자료";
    const details = '<details><summary>GPT에 전달할 프롬프트와 입력 보기</summary>' +
      '<h3>프롬프트</h3><pre>' + esc(p.instructions) + '</pre>' +
      '<details><summary>입력 원문 (JSON)</summary><pre>' + esc(JSON.stringify(p.input, null, 2)) + '</pre></details></details>';
    return panel(marketName(p.market) + " 후보 미리보기 · " + inputs.length + "종목",
      note("대상 거래일 " + p.day + " · " + provenance + " · 조회 " + clock(p.asOf)) +
      (p.market === "US" ? note("달러만으로 0주여도 원화 자동환전으로 매수할 수 있습니다. 종목별 수량은 합산하지 않으며 주문 직전에 다시 확인합니다.") +
        (power?.verified != null ? note("KIS 확인 " + fmt(power.verified) + " / " + fmt(power.total) +
          "종목 · 매수 공통 예산 " + (power.budgetUsd == null ? "미확인" : fmt(power.budgetUsd) + " USD")) :
          snapshot.mode === "paper" ? note("운영 관리 → 운영 점검 → 미국 구매력 조회 후 다시 미리보세요. 종목·거래소·거래일·기준가가 같은 최근 10분의 결과만 표시합니다. 미국장 중에는 당일 조회와 다음 개장 미리보기의 거래일이 다릅니다.") : "") : "") +
      note("입력 자료 점검 · " + (p.eligibleForModel ? "준비됨" : "자료 대기") + " · 미리보기에서는 AI 호출과 주문이 발생하지 않습니다.") +
      (p.notice ? note(p.notice) : "") + note(feedbackLine(p.input.feedback)) +
      (p.riskRule ? note("위험 공시·거래소 지정으로 매수 제외 " + p.riskRule.heldSymbols + "종목 · 공시 수집 " +
        (p.riskRule.disclosuresFetchedAt ? clock(p.riskRule.disclosuresFetchedAt) : "DART 키 등록 대기")) : "") +
      scoreOverview(p.input.selection) + values + details);
  }
  function testHtml(t) {
    const title = marketName(t.market) + (t.simulated ? " 합성 판단 테스트" : " GPT 판단 테스트");
    const prices = (n) => fmt(n) + (t.market === "KR" ? "원" : " USD");
    return panel(title, note("대상 거래일 " + t.day + " · " + t.model + " · 선택 " + t.picks.length + "종목") +
      (t.blocked && t.excluded ? note("구매력으로 보류 " + fmt(t.blocked) + "건 · 미확인 " + fmt(t.excluded.unknown) +
        " · 수량 초과 " + fmt(t.excluded.quantity) + " · 예산 초과 " + fmt(t.excluded.budget)) : "") +
      (t.feedbackUsed ? note("반영한 피드백 · " + t.feedbackUsed) : "") +
      (t.holdReasons && !t.picks.length ? note("매수 보류 · " + (t.holdReasons.buy || "모델 사유 미제공")) +
        note("매도 보류 · " + (t.holdReasons.sell || "모델 사유 미제공")) : "") +
      (t.aiGate && (t.aiGate.status === "reduced" || t.aiGate.status === "stopped") ? note(t.aiGate.reason) : "") +
      (t.picks.length ? dataRows(["종목", "판단", "수량", "지정가", "판단 이유"],
        t.picks.map((item) => [
          esc(item.company) + " · " + esc(item.symbol), esc(marketName(item.side)),
          esc(fmt(item.quantity)) + (item.gate === "stopped" ? " (정지 · 주문 안 함)" : item.gate === "reduced" ? " (절반 적용)" : ""), esc(prices(item.price)) + " (" + esc(percent(item.limitPct)) + ")", esc(item.reason),
        ])) : note(t.blocked ? "구매력 검사를 통과한 제안이 없습니다." : "이번 테스트에서는 매수·매도할 종목을 선택하지 않았습니다.")));
  }
  function status(s) {
    version.textContent = s.saved
      ? "저장 버전 " + s.saved.version + (s.saved.updatedAt ? " · " + clock(s.saved.updatedAt) : " · 기본값") + (s.dirty ? " · 편집 중" : "")
      : "";
    message.textContent = s.message;
    message.dataset.error = String(s.error);
    reload.hidden = s.pending || !(s.conflict || (!s.saved && s.error));
    reload.textContent = s.conflict ? "편집 내용 버리고 최신 저장본 불러오기" : "저장본 다시 불러오기";
    form.hidden = !s.saved;
    fields.disabled = s.pending;
    save.disabled = !s.dirty || s.conflict;
    const fixture = snapshot?.mode === "fixture";
    testButton.textContent = fixture ? "합성 판단 테스트" : "GPT 판단 테스트";
    testHelp.textContent = fixture
      ? "합성 판단 테스트는 편집 중인 전략과 합성 자료를 사용합니다. 결과는 이 화면에서 확인하며 API 비용과 주문은 발생하지 않습니다."
      : "GPT 판단 테스트는 편집 중인 전략으로 등록 모델을 호출하며 API 사용료가 발생할 수 있습니다. 결과는 이 화면에만 표시되며 전략 저장이나 주문은 발생하지 않습니다.";
  }
  function render(s) {
    if (s !== states.get(market)) return;
    for (const b of marketButtons) b.setAttribute("aria-pressed", String(b.dataset.strategyMarket === market));
    if (s.saved) restoreForm(s.draft || s.saved.settings);
    status(s);
    previewBox.innerHTML = s.preview ? previewHtml(s.preview) : "";
    testBox.innerHTML = s.test ? testHtml(s.test) : "";
  }
  function failed(s, e, saving = false) {
    if (e.status === 401) {
      signOut();
      feedback("오너 세션이 만료됐습니다. 다시 로그인하세요.", true);
      return;
    }
    if (saving && e.status === 409) s.conflict = true;
    s.message = s.conflict
      ? "다른 화면에서 새 버전을 저장했습니다. 필요한 편집 내용을 복사한 뒤 최신 저장본을 불러오세요."
      : e.message || "전략 요청을 처리할 수 없습니다.";
    s.error = true;
  }
  function accept(s, record) {
    s.saved = record;
    s.draft = null;
    s.dirty = false;
    s.conflict = false;
    s.preview = null;
    s.test = null;
  }
  async function load(m) {
    const s = init(m);
    if (s.pending) return;
    s.pending = true;
    s.message = "저장한 전략을 불러오는 중입니다.";
    s.error = false;
    render(s);
    try {
      const saved = await request("/api/strategy/" + m);
      if (s !== states.get(m)) return;
      accept(s, saved);
      s.message = "";
    } catch (e) {
      if (s === states.get(m)) failed(s, e);
    } finally {
      s.pending = false;
      render(s);
    }
  }
  function open(m = market) {
    if (market !== m) {
      marketVisit++;
      init(market).test = null;
    }
    market = m;
    const s = init(m);
    render(s);
    if (!s.dirty && !s.pending) void load(m);
  }
  for (const button of marketButtons) button.addEventListener("click", () => {
    if (button.dataset.strategyMarket !== market) open(button.dataset.strategyMarket);
  });
  reload.addEventListener("click", () => void load(market));
  function edited() {
    const s = init(market);
    if (!s.saved || s.pending) return;
    form.elements.namedItem("maxChangePct").setCustomValidity("");
    showWeights();
    s.draft = readForm();
    const saved = s.saved.settings.scoring || defaults;
    const changed = s.draft.ranking === "weighted" && (
      s.draft.scoring.lookback !== String(saved.lookback) || s.draft.scoring.newsDays !== String(saved.newsDays) ||
      factors.some(key => s.draft.scoring.weights[key] !== String(saved.weights[key]))
    );
    s.dirty = changed || keys.some((key) =>
      key === "preferHeld" ? s.draft[key] !== s.saved.settings[key] : s.draft[key] !== String(s.saved.settings[key] ?? ""),
    ) || s.draft.rules.length !== s.saved.settings.rules.length || s.draft.rules.some((r, i) => {
      const stored = s.saved.settings.rules[i];
      return r.field !== stored.field || r.op !== stored.op || r.value !== String(stored.value);
    });
    s.preview = null;
    s.test = null;
    previewBox.replaceChildren();
    testBox.replaceChildren();
    if (!s.conflict) {
      s.message = "";
      s.error = false;
    }
    status(s);
  }
  document.getElementById("strategyScoreDefaults").addEventListener("click", () => {
    restoreScoring();
    edited();
  });
  form.addEventListener("input", (event) => {
    if(event.target.dataset.slider)form.elements.namedItem("weight_"+event.target.dataset.slider).value=event.target.value;
    event.target.setCustomValidity("");
    edited();
  });
  addRule.addEventListener("click", () => {
    const rules = readForm().rules;
    if (rules.length >= 16) return;
    rules.push({field:"close", op:"gte", value:""});
    drawRules(rules);
    edited();
    ruleBox.lastElementChild.querySelector("input").focus();
  });
  ruleBox.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-remove]");
    if (!button) return;
    const rules = readForm().rules;
    rules.splice(Number(button.dataset.remove), 1);
    drawRules(rules);
    edited();
    addRule.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const m = market;
    const s = init(m);
    if (!s.saved || s.pending) return;
    const isSave = event.submitter?.value === "save";
    const isTest = event.submitter?.value === "test";
    const visit = marketVisit;
    if (isSave && (!s.dirty || s.conflict)) return;
    const raw = readForm();
    const draft = draftSettings(raw);
    if (raw.ranking !== "weighted" && s.saved.settings.scoring) draft.scoring = s.saved.settings.scoring;
    form.elements.namedItem("prompt").setCustomValidity(draft.prompt.trim() ? "" : "판단 프롬프트를 입력하세요.");
    form.elements.namedItem("maxChangePct").setCustomValidity(
      draft.maxChangePct !== null && draft.minChangePct !== null && draft.maxChangePct < draft.minChangePct
        ? "최대 등락률은 최소 등락률 이상이어야 합니다." : "",
    );
    if (!form.reportValidity()) return;
    s.draft = raw;
    s.pending = true;
    s.error = false;
    s.message = isSave ? "전략을 저장하고 있습니다." : isTest ? "판단 테스트를 실행하고 있습니다." : "조건에 맞는 후보를 조회하고 있습니다.";
    if (isTest) {
      s.test = null;
      testBox.replaceChildren();
    }
    status(s);
    try {
      const response = isSave
        ? await request("/api/strategy/" + m, {expectedVersion: s.saved.version, settings: draft})
        : isTest
          ? await request("/api/strategy/" + m + "/test", {settings: draft, confirmed: true})
          : await request("/api/strategy/" + m + "/preview", {settings: draft});
      if (s !== states.get(m)) return;
      if (isSave) {
        accept(s, response);
        s.message = marketName(m) + " 전략을 저장했습니다.";
      } else if (isTest) {
        if (visit !== marketVisit) {
          s.message = "";
          return;
        }
        s.test = response;
        s.message = "판단 테스트를 완료했습니다.";
      } else {
        s.preview = response;
        s.message = "후보 미리보기를 완료했습니다.";
      }
    } catch (e) {
      if (s === states.get(m)) failed(s, e, isSave);
    } finally {
      s.pending = false;
      render(s);
    }
  });
  function reset() {
    states = new Map();
    market = "KR";
    root.hidden = true;
    form.reset();
    form.hidden = true;
    previewBox.replaceChildren();
    testBox.replaceChildren();
    message.textContent = "";
    version.textContent = "";
  }
  return {open, reset};
})();
