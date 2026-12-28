import type { CohortDetail } from "./comparison-cohorts";
import type { Answer } from "./graph-text";

export type TraceRow = { day:string; marker:string } & ({ ref:string } | { side:"buy" | "sell" });

export function traceQuery(detail:CohortDetail, row:TraceRow) {
  const {market,id} = detail.cohort, {day,marker} = row;
  const p = detail.performance;
  const ref = "ref" in row ? row.ref : "market-" + row.side;
  if (!p || !/^[a-f0-9]{64}$/.test(p.digest) || !Number.isFinite(Date.parse(p.asOf)) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
      (market !== "KR" && market !== "US") || marker !== "plan-" + market + "-" + day ||
      !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10) !== day ||
      !("ref" in row ? /^S[1-9]\d{0,6}$/ : /^market-(buy|sell)$/).test(ref) ||
      !detail.sessions.some(s => s.marker === marker && s.day === day && s.eligible))
    throw Error("현재 성과판에서 조회할 수 있는 판단인지 확인하세요.");
  const decision = "decision:" + marker + ":" + ref;
  return {
    requestId:["cohort",Date.now().toString(36),Math.random().toString(36).slice(2),Math.random().toString(36).slice(2)].join("_"),
    market, day, decision, question:decision + " 판단 근거와 장기 성과, 체결 결과",
    asOf:p.asOf, comparisonId:id, comparisonDigest:p.digest, useModel:false, semantic:false,
  };
}

export function traceClaims(job:ReturnType<typeof traceQuery>, reply:Answer) {
  if (reply.status !== "ready") throw Error(reply.reason || "이 판단의 근거를 확인할 수 없습니다.");
  const mismatch = "선택한 판단과 성과판의 연결을 확인할 수 없습니다. 집단을 다시 조회하세요.";
  if (!reply.proof || reply.preview || reply.model || reply.market !== job.market || reply.day !== job.day ||
      Date.parse(reply.asOf) !== Date.parse(job.asOf)) throw Error(mismatch);
  const expected = [job.decision,"cohort:" + job.comparisonId,"result:" + job.comparisonDigest];
  const facts = new Map(reply.facts.map(f => [f.id,f]));
  let linked = false;
  const claims = reply.claims.flatMap(c => {
    const paths = c.factIds.map(id => {
      const f = facts.get(id);
      if (!f || !(Date.parse(f.knownAt) <= Date.parse(job.asOf)) ||
          f.path.some(k => /^(decision|cohort|result):/.test(k) && !expected.includes(k))) throw Error(mismatch);
      if (expected.every((k,i) => f.path[i] === k)) linked = true;
      return f.path;
    });
    // Never attach a standalone market or document claim to a particular decision.
    return paths.some(path => path.includes(job.decision)) ? [{ ...c,paths }] : [];
  });
  if (!linked) throw Error(mismatch);
  return claims;
}
