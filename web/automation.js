"use strict";

function automationPanel(status) {
  if (!status) return "";
  function marketCard(m) {
    const metrics = [
      ["선정 후보", fmt(m.candidates) + "종목"],
      ["자동 주문 접수", fmt(m.accepted) + "건"],
      ["매수 체결", fmt(m.buyShares) + "주"],
      ["매도 체결", fmt(m.sellShares) + "주"],
    ];
    return '<article class="auto-market"><div class="auto-heading"><h3>' +
      esc(marketName(m.market)) + '</h3><small>' + esc(m.day + " · " + m.phase) +
      '</small></div><p class="auto-decision">' + esc(m.decision) + '</p><dl>' +
      metrics.map(([label,value]) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join("") +
      '</dl>' + m.details.map(line => '<p class="auto-note">' + esc(line) + '</p>').join("") +
      '<p class="meta auto-schedule">' + esc(m.schedule) + '</p></article>';
  }
  return panel("자동매매 진행", '<div class="auto-state"><strong>' + esc(status.permission) +
    '</strong><small>' + esc(status.heartbeat) + '</small></div><div class="auto-markets">' +
    status.markets.map(marketCard).join("") + '</div>', go("journal","거래 일지"));
}
