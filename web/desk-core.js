// Shared by the classic browser entry point and Metro. Session-only, never a trade command.
export const groups = [
  ["운용 데스크",["home"]],
  ["시장 탐색",["markets","watchlist","calendar","disclosures","gurus"]],
  ["AI 판단",["evaluations","signals"]],
  ["주문·체결",["journal"]],
  ["자산·성과",["assets","portfolio"]],
  ["AX·보고서",["ax"]],
  ["전략 관리",["strategy","recommended","lab","library"]],
  ["운영 관리",["checks","account","aiops","notices"]]
];
export const ownerIds = ["evaluations","signals","watchlist","strategy","recommended","lab","library","aiops","checks"];

// A different order for the same symbol must not inherit evidence or approval state.
export function selectFocus(previous, next) {
  const clean = {market:next.market, day:next.day};
  for (const key of ["symbol","name","decisionRef","orderId","candidateId","origin","asOf"]) {
    if (typeof next[key] === "string" && next[key]) clean[key] = next[key];
  }
  if (previous && Object.keys(previous).length === Object.keys(clean).length &&
      Object.keys(clean).every(k=>previous[k] === clean[k])) return previous;
  return clean;
}
export function forSession(focus, market, day) {
  return focus?.market===market && focus.day===day ? focus : selectFocus(null,{market,day});
}

// Graph queries take a single anchor. The server validates it against the owner,
// session and observation time before selecting any facts.
export function inquiry(focus) {
  const {market,day,symbol,asOf,orderId,candidateId,decisionRef}=focus;
  const decision=orderId?'order:'+orderId:decisionRef||(candidateId?'candidate:'+candidateId:null);
  return {market,day,symbol:symbol||'',...(decision?{decision}:{}),...(asOf?{asOf}:{})};
}
