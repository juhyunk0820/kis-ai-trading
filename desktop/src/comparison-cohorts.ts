type Market = "KR" | "US";
type Range = { market:Market; from:string; to:string };
export type Cohort = Range & {
  id:string; kind:"auto" | "manual"; expected:number; verified:number; frozenAt:string; digest:string;
};
export type CohortList = { items:Cohort[]; note:string };
export type Horizon = 1 | 5 | 20;
export type Judgment = "buy" | "sell" | "hold" | "unselected";
type Dates = { day:string; marker:string };
type Returns = { horizon:Horizon; stockPct:number | null; relativePct:number | null };
type Group = Returns & { kind:Judgment; total:number; stockCount:number; paired:number };
export type Axis = "model" | "prompt" | "strategy";
export type Split = "review" | "holdout" | "pending";
type Breakdown = { axis:Axis; key:string; label:string; split:Split; sessions:number; groups:Group[] };
export type Performance = {
  asOf:string; digest:string;
  groups:Group[]; breakdowns?:Breakdown[];
  rows:(Dates & {
    ref:string; symbol:string; kind:Judgment; benchmark:"KOSPI" | "KOSDAQ" | "SP500";
    levels:(Returns & { day?:string | null; benchmarkPct:number | null; reason:string | null })[];
  })[];
  marketHolds:(Dates & { side:"buy" | "sell"; reason:string })[];
};
export type Revision = Pick<Performance,"digest" | "asOf">;
export type CohortDetail = { cohort:Cohort; note:string; performance?:Performance | null; revisions?:Revision[]; sessions:{
  day:string; marker:string; split:Split;
  eligible:boolean; count:number; reason:string | null; archived:boolean;
}[] };

const endpoint = "/api/evaluation/cohorts";
export function cohortPath(id?:string, revision?:string) {
  if (id === undefined && revision === undefined) return endpoint;
  if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw Error("비교 집단을 다시 선택하세요.");
  if (revision !== undefined && !/^[a-f0-9]{64}$/.test(revision)) throw Error("성과판 지문을 확인할 수 없습니다.");
  return endpoint + "?id=" + id + (revision ? "&revision=" + revision : "");
}

export function verifyCohort(expected:Cohort, detail:CohortDetail, revision?:Revision) {
  const item = detail.cohort;
  if (item.id !== expected.id || item.digest !== expected.digest || item.market !== expected.market)
    throw Error("요청한 집단과 고정판이 일치하지 않습니다. 목록을 다시 조회하세요.");
  // The same observations can have the same digest at two distinct cutoffs.
  if (revision && (!detail.performance || detail.performance.digest !== revision.digest ||
      Date.parse(detail.performance.asOf) !== Date.parse(revision.asOf)))
    throw Error("저장한 성과판이 없거나 선택한 지문 또는 평가 시각이 일치하지 않습니다.");
}
function validDay(day:string) {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10) === day;
}
// Only the server knows the selected exchange's close, special sessions and holidays.
export function freezeRequest(market:Market, start:string, end:string):Range {
  const from = start.trim(), to = end.trim();
  if (market !== "KR" && market !== "US") throw Error("국내 또는 미국 시장을 선택하세요.");
  if (!validDay(from) || !validDay(to)) throw Error("시작일과 종료일을 YYYY-MM-DD 형식으로 확인하세요.");
  if (from > to) throw Error("종료일은 시작일과 같거나 더 늦어야 합니다.");
  return {market,from,to};
}
export const cohortTitle = (item:Cohort) => (item.market === "KR" ? "국내" : "미국") +
  (item.kind === "auto" ? " · 자동 20거래일" : " · 수동") + " · " + item.from + " ~ " + item.to;
export const splitLabel = (split:string) => split === "review" ? "검토" : split === "holdout" ? "검증" :
  split === "pending" ? "보류" : "미확인";

export const kindLabel = (kind:Judgment) => ({buy:"매수",sell:"매도",hold:"종목 보류",unselected:"미선정"})[kind];

export function versionResults(rows:Performance["breakdowns"], axis:Axis, split:Split, horizon:Horizon) {
  return (rows ?? []).filter(v => v.axis === axis && v.split === split)
    .map(v => ({...v, groups:v.groups.filter(g => g.horizon === horizon)}));
}

// Show published values verbatim. The stock path is not a signed trade P&L.
export function cohortResults(data:Performance, horizon:Horizon, kind?:Judgment) {
  return {
    groups:data.groups.filter(g => g.horizon === horizon),
    rows:data.rows.filter(r => !kind || r.kind === kind).map(r => ({
      day:r.day, marker:r.marker, ref:r.ref, symbol:r.symbol, kind:r.kind,
      benchmark:r.benchmark === "SP500" ? "S&P 500" : r.benchmark,
      level:r.levels.find(v => v.horizon === horizon),
    })),
  };
}
