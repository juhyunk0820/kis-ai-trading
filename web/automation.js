"use strict";

let powerRequestEpoch = null;
async function checkUsPower(button) {
  if (!snapshot?.canManageStrategy || snapshot.mode !== "paper" ||
      snapshot.automation?.usBuyingPower?.status === "checking" || powerRequestEpoch === epoch) return;
  const id = epoch;
  powerRequestEpoch = id;
  button.disabled = true;
  try {
    const result = await request("/api/strategy/US/power", {});
    if (id !== epoch) return;
    feedback(result.started ? "미국 후보의 KIS 매수 가능 수량을 조회합니다." :
      "이미 조회 중이거나 KIS 연결 대기 중입니다. 1분 후 다시 시도하세요.");
    queueRefresh();
  } catch (e) {
    if (id !== epoch) return;
    if (e.status === 401) signOut();
    feedback(e.message, true);
  } finally {
    if (powerRequestEpoch === id) {
      powerRequestEpoch = null;
      const current = byId("checkUsPower");
      if (current) current.disabled = snapshot?.automation?.usBuyingPower?.status === "checking";
    }
  }
}

function buyingPowerPanel(p) {
  const state = {idle:"조회 대기", checking:"조회 중", ready:"조회 완료", partial:"일부 확인", unavailable:"조회 불가", stale:"이전 조회"}[p.status];
  const amount = (n, unit) => n == null ? "미확인" : fmt(n) + unit;
  const totals = [
    ["원화 예수금", amount(p.cashKrw, "원")], ["달러 예수금", amount(p.cashUsd, " USD")],
    ["적용 환율", amount(p.exchangeRate, "원/USD")], ["매수 공통 예산", amount(p.budgetUsd, " USD")],
  ];
  const checking = p.status === "checking";
  const stale = p.status === "stale";
  const rows = p.items?.length ? '<details id="usPowerDetails"' + (byId("usPowerDetails")?.open ? ' open' : '') +
    '><summary>종목별 수량 보기 · ' + fmt(p.items.length) + '종목</summary>' +
    dataRows(["종목", "기준가", "KIS 매수 가능", "환전 후 참고", "조회 시각"],
      p.items.map(x => [esc(x.symbol), amount(x.price, " USD"), amount(x.quantity, "주"),
        amount(x.afterExchangeQuantity, "주"), esc(clock(x.checkedAt))])) + '</details>' : "";
  return '<section class="us-power" aria-label="미국 주식 구매력"><div class="auto-heading"><div><h3>미국 주식 구매력</h3>' +
    '<span class="power-status" data-status="' + esc(p.status) + '">' + esc(state) +
    (checking ? " " + fmt(p.checked) + " / " + fmt(p.total) : "") + '</span></div>' +
    '<button type="button" id="checkUsPower"' + (checking || powerRequestEpoch === epoch ? " disabled" : "") + '>' +
    (checking ? "KIS 조회 중" : "미국 구매력 조회") + '</button></div>' +
    '<small>거래일 ' + esc(p.day) + ' · ' + (p.checkedAt ? "마지막 조회 " + esc(clock(p.checkedAt)) : "조회 전") + '</small>' +
    '<dl>' + totals.map(([label,value]) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>').join("") + '</dl>' +
    (p.total ? '<p class="power-result">' + (stale ? "이전 결과 · " : "") +
      'KIS 확인 ' + fmt(p.verified) + ' / ' + fmt(p.total) + '종목 · 1주 이상 매수 가능 ' + fmt(p.buyable) + '종목' +
      '<span>' + (p.previousDay ? "이전 거래일 구매력 기록" : p.reviewed === false ? "장전 GPT 판단 대기" :
        'GPT 선정 매수 ' + fmt(p.selectedBuys) + ' · 매도 ' + fmt(p.selectedSells) + ' · 구매력으로 보류 ' + fmt(p.blocked) + '건') + '</span></p>' : "") +
    (p.reason ? '<p class="auto-note">' + esc(p.reason) + '</p>' : "") +
    '<p class="meta">원화 자동환전을 이용하면 달러 예수금이 0이어도 매수할 수 있습니다. 종목별 수량은 같은 예산을 쓰므로 합산하지 않습니다. 조회만으로 환전이나 주문이 진행되지는 않습니다.</p>' +
    rows + '</section>';
}

// US executions can fall on the next Korean date.
const autoStepTime = new Intl.DateTimeFormat("ko-KR", {
  month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false, timeZone:"Asia/Seoul",
});

function automationTimeline(progress) {
  const steps = progress.steps.map(step => {
    const when = step.at && Number.isFinite(Date.parse(step.at))
      ? '<time datetime="' + esc(step.at) + '">' + esc(autoStepTime.format(new Date(step.at))) + ' KST</time>' : "";
    return '<li data-tone="' + esc(step.tone) + '"' + (step.tone === "running" ? ' aria-current="step"' : "") + '>' +
      '<div class="auto-step-head"><strong>' + esc(step.label) + '</strong><span>' + esc(step.status) + '</span>' + when + '</div>' +
      (step.detail ? '<p>' + esc(step.detail) + '</p>' : "") + '</li>';
  });
  return '<p class="auto-decision" data-tone="' + esc(progress.tone) + '">' + esc(progress.headline) + '</p>' +
    '<ol class="auto-steps" aria-label="장전 자동매매 단계">' + steps.join("") + '</ol>' +
    progress.notes.map(line => '<p class="auto-note">' + esc(line) + '</p>').join("");
}

function legacyAutomationSummary(m) {
  const metrics = [
    ["선정 후보", fmt(m.candidates) + "종목"],
    ["자동 주문 접수", fmt(m.accepted) + "건"],
    ["매수 체결", fmt(m.buyShares) + "주"],
    ["매도 체결", fmt(m.sellShares) + "주"],
  ];
  return '<p class="auto-decision">' + esc(m.decision) + '</p><dl>' +
    metrics.map(([label,value]) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join("") +
    '</dl>' + m.details.map(line => '<p class="auto-note">' + esc(line) + '</p>').join("");
}

function automationPanel(status, showPower = false, showEvaluations = false) {
  if (!status) return "";
  function marketCard(m) {
    return '<article class="auto-market"><div class="auto-heading"><h3>' +
      esc(marketName(m.market)) + '</h3><small>' + esc(m.day + " · " + m.phase) + '</small></div>' +
      (m.progress ? automationTimeline(m.progress) : legacyAutomationSummary(m)) +
      '<p class="meta auto-schedule">' + esc(m.schedule) + '</p></article>';
  }
  return panel("자동매매 진행", '<div class="auto-state"><strong>' + esc(status.permission) +
    '</strong><small>' + esc(status.heartbeat) + '</small></div><div class="auto-markets">' +
    status.markets.map(marketCard).join("") + '</div>' +
    (showPower && status.usBuyingPower ? buyingPowerPanel(status.usBuyingPower) : ""),
    '<div class="controls">' + (showEvaluations ? go("evaluations","AI 판단 평가") : "") + go("journal","거래 일지") + '</div>');
}
