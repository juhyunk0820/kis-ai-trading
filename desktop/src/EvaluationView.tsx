import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { DecisionTrace } from "./DecisionTrace";
import { evaluationRef, when } from "./ontology-text";
import { NavReview } from "./NavReview";
import { ComparisonCohorts } from "./ComparisonCohorts";
import { HttpError, request, type Session } from "./connection";
import { theme } from "./theme";
import {
  decisionKind, decisionReason, evaluationPath, execution, kinds, markets, money, pageSize, pct, sample, states,
  type Decision, type EvaluationFilter, type EvaluationPage,
} from "./evaluation-text";

const traceRef = (r: Decision) => {
  const ref = evaluationRef(r.id);
  return !r.legacy && r.decisionRef === ref ? ref : "";
};

function Detail({ row: r }: { row: Decision }) {
  const action = r.kind === "buy" || r.kind === "sell";
  return <View style={s.detail}>
    <Text style={s.body}>{decisionReason(r)}</Text>
    <Text style={s.note}>{r.decidedAt ? when(r.decidedAt) : "판단 시각 미확인"} · {r.model ?? "모델 미확인"} · 전략 {r.strategy ?? "—"} · 프롬프트 {r.prompt ?? "—"}</Text>
    {!!traceRef(r) && <Text selectable style={s.note}>판단 근거 · {traceRef(r)}</Text>}
    {r.rank !== null && <Text style={s.note}>입력 순위 {r.rank} · {r.closeDay ?? "일자 미확인"} 등락 {pct(r.changePct)} · 전달 자료 {r.evidence.length}건</Text>}
    {r.legacy && <Text style={s.warn}>과거 부분 복원본입니다. 모델의 원제안과 당시 입력 전체를 확인할 수 없습니다.</Text>}
    {action && <>
      <Text style={s.body}>{r.legacy ? "원제안 미확인" : "제안 " + (r.proposed ?? "—") + "주"} · 검사 후 {r.allowed ?? "—"}주 · 지정가 {money(r.limit, r.market)}</Text>
      <Text style={s.em}>{execution(r)} · 평균 체결가 {money(r.avg, r.market)}</Text>
      {!!r.executionIssue && <Text style={s.warn}>{r.executionIssue}</Text>}
      {!!r.order?.observationRef && <Text selectable style={s.note}>주문 관측 · {r.order.observationRef} · {when(r.order.observedAt)}</Text>}
      {r.kind === "sell" && <Text style={s.body}>비용 전 실현손익 {money(r.realized, r.market)}</Text>}
    </>}
    {(action || r.kind === "hold" || r.kind === "market_hold") && <>
      <View style={s.row}>{r.levels.map(l => <View style={s.period} key={l.h}>
        <Text style={s.em}>{l.h}거래일 · {l.day ?? "날짜 미확인"}</Text>
        <Text style={l.state === "scored" || l.state === "observed" ? s.note : s.warn}>{states[l.state] ?? "확인 중"}</Text>
        {r.symbol && <Text style={s.body}>종목 {pct(l.stockPct)}</Text>}
        <Text style={s.body}>{r.benchmark === "SP500" ? "S&P 500" : r.benchmark} {pct(l.indexPct)}</Text>
        {action && <>
          <Text style={s.body}>방향 초과 {pct(l.relative, true)}</Text>
          <Text style={s.body}>체결가 기준 {pct(l.mark)}</Text>
        </>}
      </View>)}</View>
      <Text style={s.note}>{action
        ? "판단일을 첫 거래일로 셉니다. 매수는 지수보다 더 오른 폭, 매도는 덜 오른 폭이 양수입니다. 체결가 기준은 매도 후 하락을 양수로 표시합니다."
        : "보류 이후의 등락만 관찰합니다. 가상 주문이나 손익은 계산하지 않습니다."}</Text>
    </>}
  </View>;
}

function Summary({ data }: { data: EvaluationPage }) {
  const [period, setPeriod] = useState(5);
  const stats = data.stats.find(x => x.h === period);
  const p = data.portfolio;
  return <>
    <Box title="전체 자동매매 판단">
      <View style={s.row}>{[1, 5, 20].map(h => <Button key={h} secondary={period !== h} selected={period === h}
        onPress={() => setPeriod(h)}>{h + "거래일"}</Button>)}</View>
      <Text style={s.note}>조회 조건과 무관한 전체 평가본입니다. 과거 부분 복원 {data.legacyRuns}회와 오너 개입 주문은 자동매매 집계에서 제외합니다.</Text>
      {stats && <>
        <Text style={s.body}>제안 {stats.auto}건 → 접수 {stats.accepted}건 → 체결 {stats.filled}건</Text>
        {stats.unlinked != null && stats.unconfirmed != null && <Text style={s.note}>연결 미확인 {stats.unlinked}건 · 주문 결과 미확정 {stats.unconfirmed}건</Text>}
        <Text style={s.em}>{sample(stats)}</Text>
        <Text style={s.body}>체결가 기준 평균 {pct(stats.mark)} · 산출 {stats.marked}건</Text>
        <Text style={s.note}>초과 성과 미산출 {stats.unscored}건 중 기간 미도래 {stats.waiting}건 · 시장 보류 {stats.marketHolds}건 · 종목 보류 {stats.holds}건 · 미선정 {stats.unselected}건</Text>
        {(stats.invalid > 0 || data.invalidHolds > 0) && <Text style={s.warn}>검증 제외 {stats.invalid}건 · 유효하지 않은 보류 응답 {data.invalidHolds}건</Text>}
      </>}
    </Box>
    <Box title="모델별 표본">
      <Text style={s.note}>{data.groups.length ? "기간과 전략, 표본 수가 달라 직접 순위를 매길 수 없습니다." : "모델과 프롬프트가 확인된 자동매매 제안이 없습니다."}</Text>
      {data.groups.map((g, i) => {
        const stat = g.stats.find(x => x.h === period);
        return <View key={i} style={s.item}>
          <Text style={s.em}>{g.model} · {markets[g.market]} {kinds[g.side]} · {g.from} ~ {g.to}</Text>
          <Text style={s.note}>전략 {g.strategy ?? "—"} · 설정 {g.strategyHash?.slice(0, 8) ?? "—"} · 프롬프트 {g.prompt}</Text>
          {stat && <Text style={s.body}>{sample(stat)}</Text>}
        </View>;
      })}
    </Box>
    <Box title="계좌 전체 · 원화 순자산">
      <Text style={s.body}>누적 수익률 {pct(p.returnPct)} · 최대 낙폭 {pct(p.drawdownPct)} · 위험 대비 성과 {p.riskAdjusted?.toFixed(3) ?? "—"} · {p.days}일</Text>
      {p.reason && <Text style={s.warn}>{p.reason}</Text>}
      {p.reviewed?.returnPct != null && <Text style={s.body}>명세 확인 구간 {p.reviewed.from} ~ {p.reviewed.to} · 누적 수익률 {pct(p.reviewed.returnPct)} · 순손익 {p.reviewed.netPnlKrw?.toLocaleString("ko-KR")}원</Text>}
      <Text style={s.note}>수동 거래를 포함한 계좌 전체의 평가본 기준 성과입니다. 위험 대비 성과는 일별 초과수익 평균을 표본 표준편차로 나눈 값이며 연율로 환산하지 않습니다.</Text>
    </Box>
  </>;
}

export function EvaluationView({ session, mode, initial, onExpired }: {
  session: Session; mode: EvaluationPage["mode"]; initial: EvaluationFilter; onExpired: (message: string) => void;
}) {
  const [tab, setTab] = useState<"trace" | "summary" | "nav" | "cohorts">("trace");
  const canCompare = mode === "paper" || mode === "fixture";
  const [filter, setFilter] = useState(initial);
  const [query, setQuery] = useState({ path: evaluationPath(initial) });
  const [data, setData] = useState<EvaluationPage | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState("");
  function load(next: EvaluationFilter, offset = 0) {
    setFilter(next);
    setQuery({ path: evaluationPath(next, offset, data?.revision) });
    setExpanded("");
    setData(null);
    setError("");
  }
  useEffect(() => {
    let active = true;
    request<EvaluationPage>(session.base, query.path, session.token).then(result => {
      if (!active) return;
      if (!result || result.mode !== mode || !Array.isArray(result.records)) {
        setError("현재 계좌 환경에 맞는 평가본을 확인할 수 없습니다.");
        return;
      }
      setData(result);
      setExpanded(result.records[0]?.id ?? "");
    }).catch(e => {
      if (!active) return;
      if (e instanceof HttpError && e.status === 401) return onExpired(e.message);
      if (e instanceof HttpError && e.status === 409) setError("평가본이 변경됐습니다. 새로고침하면 첫 페이지부터 조회합니다.");
      else if (e instanceof HttpError && e.status === 503) setError("아직 발행된 평가본이 없습니다. 잠시 후 다시 조회하세요.");
      else setError(e instanceof Error ? e.message : "평가 조회에 실패했습니다.");
    });
    return () => { active = false; };
  }, [session, mode, query, onExpired]);

  return <>
    <View style={s.row}>
      <Button secondary={tab !== "trace"} selected={tab === "trace"} onPress={() => setTab("trace")}>판단 추적</Button>
      <Button secondary={tab !== "summary"} selected={tab === "summary"} onPress={() => setTab("summary")}>성과 집계</Button>
      {mode === "paper" && <Button secondary={tab !== "nav"} selected={tab === "nav"} onPress={() => setTab("nav")}>일별 명세</Button>}
      {canCompare && <Button secondary={tab !== "cohorts"} selected={tab === "cohorts"} onPress={() => setTab("cohorts")}>장기 비교</Button>}
      {(tab === "trace" || tab === "summary") && <Button secondary disabled={!data && !error} onPress={() => load(filter)}>평가 새로고침</Button>}
    </View>
    {mode === "paper" && tab === "nav" ? <NavReview session={session} onExpired={onExpired} /> :
      canCompare && tab === "cohorts" ? <ComparisonCohorts session={session} mode={mode} initialMarket={filter.market} onExpired={onExpired} /> :
      error ? <Text accessibilityRole="alert" style={s.warn}>{error}</Text> : !data ? <Text style={s.note}>평가본을 확인하고 있습니다.</Text> : <>
      <Text style={s.note}>기준 {when(data.asOf)} · 평가본 {data.revision.slice(0, 10)} · 산식 {data.formula} · {data.runCount}회차</Text>
      {data.stale && <Text accessibilityRole="alert" style={s.warn}>갱신하지 못해 마지막으로 검증한 평가본을 표시합니다.</Text>}
      {data.formula === "v1" && <Text style={s.warn}>이전 산식으로 발행된 자료입니다. 판단과 주문의 연결 및 계좌 비용은 재검증이 필요합니다.</Text>}
      {tab === "summary" ? <Summary data={data} /> : <Box title="판단 기록">
        <View style={s.row}>
          <Button selected={!filter.market} secondary={!!filter.market} onPress={() => load({...filter, market:undefined})}>전체 시장</Button>
          {(Object.keys(markets) as (keyof typeof markets)[]).map(m => <Button key={m}
            selected={filter.market === m} secondary={filter.market !== m} onPress={() => load({...filter, market:m})}>{markets[m]}</Button>)}
          {filter.day && <Button secondary onPress={() => load({...filter, day:undefined})}>{filter.day + " · 날짜 해제"}</Button>}
        </View>
        <View style={s.row}>
          <Button selected={!filter.kind} secondary={!!filter.kind} onPress={() => load({...filter, kind:undefined})}>전체 판단</Button>
          {(Object.keys(kinds) as (keyof typeof kinds)[]).map(k => <Button key={k}
            selected={filter.kind === k} secondary={filter.kind !== k} onPress={() => load({...filter, kind:k})}>{kinds[k]}</Button>)}
        </View>
        {data.total === 0 ? <Text style={s.note}>조건에 맞는 판단 기록이 없습니다.</Text> :
          <View style={s.row}>
            <Text style={s.note}>총 {data.total}건 · {data.offset + 1}–{data.offset + data.records.length}건</Text>
            <Button secondary disabled={!data.offset} onPress={() => load(filter, Math.max(0, data.offset - pageSize))}>이전</Button>
            <Button secondary disabled={data.offset + pageSize >= data.total} onPress={() => load(filter, data.offset + pageSize)}>다음</Button>
          </View>}
        {data.records.map(r => <View key={r.id} style={s.item}>
          <View style={s.row}>
            <Text style={s.note}>{r.day} · {markets[r.market]}</Text>
            <Text style={s.title}>{r.name}{r.symbol ? " (" + r.symbol + ")" : ""}</Text>
            <Text style={s.em}>{decisionKind(r)}</Text>
            {r.legacy && <Text style={s.warn}>부분 복원</Text>}
            <Button secondary selected={expanded === r.id} onPress={() => setExpanded(expanded === r.id ? "" : r.id)}>
              {expanded === r.id ? "접기" : "근거와 결과"}
            </Button>
          </View>
          {expanded === r.id && <Detail row={r} />}
          {expanded === r.id && mode !== "live" && !!traceRef(r) &&
            <DecisionTrace session={session} onExpired={() => onExpired("오너 인증이 만료됐습니다.")} decision={traceRef(r)} asOf={data.asOf} />}
        </View>)}
      </Box>}
    </>}
  </>;
}

const s = StyleSheet.create({
  row: { flexDirection:"row", alignItems:"center", flexWrap:"wrap", columnGap:10, rowGap:6 },
  item: { borderTopWidth:1, borderColor:theme.border, paddingVertical:9, gap:6 },
  detail: { backgroundColor:theme.panel2, padding:14, borderRadius:6, gap:8 },
  period: { flexBasis:190, flexGrow:1, backgroundColor:theme.panel, borderRadius:6, padding:12, gap:5 },
  title: { color:theme.text, fontSize:16, fontWeight:"700", flexGrow:1 },
  em: { color:theme.mint, fontWeight:"700", fontSize:15 },
  body: { color:theme.text, fontSize:14, lineHeight:21 },
  note: { color:theme.muted, fontSize:13, lineHeight:19 },
  warn: { color:theme.focus, fontSize:14, lineHeight:20 },
});
