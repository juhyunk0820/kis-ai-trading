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
  const ruleFields = {
    close: "최근 종가", previousClose: "직전 종가", changePct: "등락률 (%)",
    absChangePct: "등락 폭 (%)", volume: "거래량 (주)", tradedValue: "추정 거래대금 (종가 × 거래량)", heldQty: "보유 수량 (주)",
  };
  const operators = {gt: "초과 (>)", gte: "이상 (≥)", lt: "미만 (<)", lte: "이하 (≤)", eq: "같음 (=)"};
  const keys = ["limit", "ranking", "preferHeld", "maxAgeDays", "minChangePct", "maxChangePct", "minVolume", "ruleMatch", "prompt", "considerations"];
  let market = "KR";
  let states = new Map();
  let marketVisit = 0;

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
  }
  function draftSettings(raw) {
    return {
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
  function previewHtml(p) {
    const inputs = p.input.inputs;
    const values = inputs.length ? dataRows(
      ["순위", "종목", "등락률", "거래량", "보유 수량", p.market === "US" ? "달러 예수금 기준(주)" : "추정 매수 가능"],
      inputs.map((item, i) => [
        String(i + 1),
        esc(item.company) + " · " + esc(item.symbol) + (item.closeDay ? " · 종가 " + esc(item.closeDay) : "") +
          (item.risk ? " · 매수 제외(" + esc(item.risk.join(", ")) + ")" : ""),
        esc(percent(item.changePct)),
        esc(fmt(item.volume)), esc(fmt(item.held)), esc(fmt(item.estimatedCashShares)),
      ]),
    ) : note("조건을 충족한 후보가 없습니다.");
    const provenance = p.fixture ? "검증용 합성 계좌" : "저장된 계좌·시장 자료";
    const details = '<details><summary>GPT에 전달할 프롬프트와 입력 보기</summary>' +
      '<h3>프롬프트</h3><pre>' + esc(p.instructions) + '</pre>' +
      '<h3>입력 자료</h3><pre>' + esc(JSON.stringify(p.input, null, 2)) + '</pre></details>';
    return panel(marketName(p.market) + " 후보 미리보기 · " + inputs.length + "종목",
      note("대상 거래일 " + p.day + " · " + provenance + " · 조회 " + clock(p.asOf)) +
      (p.market === "US" ? note("달러 예수금 기준 수량은 원화 자동환전을 제외한 참고값입니다. KIS 주문가능수량은 주문 직전에 확인합니다.") : "") +
      note("입력 자료 점검 · " + (p.eligibleForModel ? "준비됨" : "자료 대기") + " · 미리보기에서는 AI 호출과 주문이 발생하지 않습니다.") +
      (p.notice ? note(p.notice) : "") + note(feedbackLine(p.input.feedback)) +
      (p.riskRule ? note("위험 공시·거래소 지정으로 매수 제외 " + p.riskRule.heldSymbols + "종목 · 공시 수집 " +
        (p.riskRule.disclosuresFetchedAt ? clock(p.riskRule.disclosuresFetchedAt) : "DART 키 등록 대기")) : "") + values + details);
  }
  function testHtml(t) {
    const title = marketName(t.market) + (t.simulated ? " 합성 판단 테스트" : " GPT 판단 테스트");
    const prices = (n) => fmt(n) + (t.market === "KR" ? "원" : " USD");
    return panel(title, note("대상 거래일 " + t.day + " · " + t.model + " · 선택 " + t.picks.length + "종목") +
      (t.feedbackUsed ? note("반영한 피드백 · " + t.feedbackUsed) : "") +
      (t.holdReasons && !t.picks.length ? note("매수 보류 · " + (t.holdReasons.buy || "모델 사유 미제공")) +
        note("매도 보류 · " + (t.holdReasons.sell || "모델 사유 미제공")) : "") +
      (t.aiGate && (t.aiGate.status === "reduced" || t.aiGate.status === "stopped") ? note(t.aiGate.reason) : "") +
      (t.picks.length ? dataRows(["종목", "판단", "수량", "지정가", "판단 이유"],
        t.picks.map((item) => [
          esc(item.company) + " · " + esc(item.symbol), esc(marketName(item.side)),
          esc(fmt(item.quantity)) + (item.gate === "stopped" ? " (정지 · 주문 안 함)" : item.gate === "reduced" ? " (절반 적용)" : ""), esc(prices(item.price)) + " (" + esc(percent(item.limitPct)) + ")", esc(item.reason),
        ])) : note("이번 테스트에서는 매수·매도할 종목을 선택하지 않았습니다.")));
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
    s.draft = readForm();
    s.dirty = keys.some((key) =>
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
  form.addEventListener("input", (event) => {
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
