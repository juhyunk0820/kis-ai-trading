import { theme } from "./theme";
import {useApprovalReady,approvalWait} from "./ApprovalGate";
import React, {useCallback, useEffect, useRef, useState} from "react";
import {StyleSheet, Text, TextInput, View} from "react-native";
import {HttpError, request, type Session} from "./connection";
import {Box, Button} from "./controls";
import {factorKeys, factorLabels, feedbackLine, operatorLabels, parseForm, parseScoring, rankingLabels, ruleLabels, scoringForm, toForm, usSharesLine} from "./strategy-form";
import type {DecisionTest, Preview, RuleForm, StrategyForm, StrategyMarket, StrategyRecord} from "./strategy-form";

const marketLabels = {KR: "국내", US: "미국"} as const;
const marketKeys = ["KR", "US"] as const;
const rankKeys = ["weighted", "abs_change", "gainers", "losers", "volume"] as const;
const numericFields = [
  ["limit", "최대 후보 수 (1~200종목)"],
  ["maxAgeDays", "최근 종가의 최대 경과 일수 (1~30일)"],
  ["minChangePct", "최소 등락률 (%)"],
  ["maxChangePct", "최대 등락률 (%)"],
  ["minVolume", "최소 거래량 (주)"],
] as const;

type OwnerProps = {session: Session; onExpired: (message: string) => void; active: boolean; fixture: boolean};
function stamp(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", {timeZone: "Asia/Seoul", hour12: false}) + " KST";
}

function WeightEditor({market, value, disabled, onChange}: {
  market: StrategyMarket; value: StrategyForm["scoring"]; disabled: boolean; onChange: (v: StrategyForm["scoring"]) => void;
}) {
  const parsed = parseScoring(value);
  const weights = parsed.value?.weights;
  const sum = weights ? factorKeys.reduce((total, key) => total + weights[key], 0) : 0;
  const definitions = {
    liquidity: "일평균 거래대금 (종가 × 거래량)",
    size: market === "KR" ? "국내 시가총액" : "미국 연간 재무제표의 자산총계",
    financial: "수익성·성장·건전성 평가",
    trend: "기간 수익률이 높을수록 가점",
    stability: "일간 수익률 편차가 작을수록 가점",
    news: "사용이 허용된 SBH 관련 기사 수",
  };
  return (
    <View style={s.rule}>
      <View style={s.spread}>
        <Text style={s.label}>{marketLabels[market]} 종합 점수 가중치</Text>
        <Button secondary disabled={disabled} onPress={() => onChange(scoringForm())}>
          {marketLabels[market] + " 가중치·기간 기본값 복원"}
        </Button>
      </View>
      <Text style={s.note}>0~100 사이의 정수를 입력하세요. 0인 기준은 제외하고 나머지는 합계에 맞춰 비율을 계산합니다. 보유 우선을 켜면 필터를 통과한 보유 종목을 먼저 선정합니다.</Text>
      <View style={s.fields}>
        {factorKeys.map(key => {
          const share = weights && sum ? weights[key] / sum * 100 : null;
          return (
            <View key={key} style={[s.field, s.factor]}>
              <View style={s.spread}>
                <Text style={s.label}>{factorLabels[key]}</Text>
                <Text style={s.score}>{share == null ? "—" : share === 0 ? "제외" : share.toFixed(1) + "%"}</Text>
              </View>
              <TextInput accessibilityLabel={factorLabels[key] + " 가중치"} style={s.input} editable={!disabled}
                value={value.weights[key]} onChangeText={text => onChange({...value, weights: {...value.weights, [key]: text}})} />
              <View style={s.track}><View style={[s.fill, {width: `${share ?? 0}%`}]} /></View>
              <Text style={s.note}>{definitions[key]}</Text>
            </View>
          );
        })}
      </View>
      <View style={s.fields}>
        {([["lookback", "가격 분석 기간 (5~60거래일)"], ["newsDays", "뉴스 집계 기간 (1~30일)"]] as const).map(([key, label]) => (
          <View key={key} style={s.field}>
            <Text style={s.label}>{label}</Text>
            <TextInput accessibilityLabel={label} style={s.input} editable={!disabled} value={value[key]}
              onChangeText={text => onChange({...value, [key]: text})} />
          </View>
        ))}
      </View>
      {parsed.error ? <Text style={s.error}>{parsed.error}</Text> :
        <Text style={s.note}>가중치 합계 {sum} · 자료가 없는 항목은 중립 50점으로 계산합니다.</Text>}
    </View>
  );
}

function PreviewResult({result}: {result: Preview}) {
  const [expanded, setExpanded] = useState(false);
  const [showInput, setShowInput] = useState(false);
  const candidates = result.input.inputs;
  const selection = result.input.selection;
  const power = result.input.buyingPower;
  const used = factorKeys.filter(k => !selection?.weights || selection.weights[k] > 0);
  return (
    <Box title="미리보기 결과">
      <Text selectable style={s.text}>
        {marketLabels[result.market]} 거래일 {result.day} · {result.fixture ? "합성 자료" : "저장된 시장 자료"}
      </Text>
      <Text style={s.note}>{stamp(result.asOf)} · 후보 {candidates.length}종목 · {result.eligibleForModel ? "판단 입력 준비됨" : "판단 입력 대기"}</Text>
      {result.notice ? <Text style={s.note}>{result.notice}</Text> : null}
      {selection && (
        <View style={s.factor}>
          <Text style={s.label}>필터 통과 {selection.eligible.toLocaleString("ko-KR")}종목 · 가격 {selection.lookback}거래일 · 뉴스 {selection.newsDays}일</Text>
          <Text selectable style={s.note}>자료가 있는 종목 수 · {used.map(k => factorLabels[k] + " " + selection.coverage[k].toLocaleString("ko-KR")).join("   /   ")}</Text>
          <Text style={s.note}>각 기준은 100점 만점입니다. 자료가 없는 항목은 중립 50점으로 반영됩니다.</Text>
        </View>
      )}
      {result.market === "US" ? <>
        <Text style={s.note}>달러만으로 0주여도 원화 자동환전으로 매수할 수 있습니다. 종목별 수량은 합산하지 않으며 주문 직전에 다시 확인합니다.</Text>
        {power?.verified != null ? <Text style={s.text}>KIS 확인 {power.verified} / {power.total}종목 · 매수 공통 예산 {power.budgetUsd == null ? "미확인" : power.budgetUsd.toLocaleString("ko-KR") + " USD"}</Text> :
          !result.fixture && <Text style={s.note}>모의계좌에서는 운영 관리 → 운영 점검 → 미국 구매력 조회 후 다시 미리보세요. 종목·거래소·거래일·기준가가 같은 최근 10분의 결과만 표시합니다. 미국장 중에는 당일 조회와 다음 개장 미리보기의 거래일이 다릅니다.</Text>}
      </> : null}
      <Text style={s.note}>{feedbackLine(result.input.feedback)}</Text>
      {result.riskRule ? <Text style={s.note}>위험 공시·거래소 지정으로 매수 제외 {result.riskRule.heldSymbols}종목 · 공시 수집 {result.riskRule.disclosuresFetchedAt ? stamp(result.riskRule.disclosuresFetchedAt) : "DART 키 등록 대기"}</Text> : null}
      {candidates.slice(0, expanded ? undefined : 10).map((c, index) => (
        <View key={c.ref} style={s.candidate}>
          <View style={s.spread}>
            <Text selectable style={s.label}>{index + 1}. {c.company} · {c.symbol}</Text>
            {c.selection && <Text style={s.score}>종합 {c.selection.score.toFixed(1)}점</Text>}
          </View>
          {c.selection && <Text selectable style={s.text}>{used.map(k => {
            const points = c.selection?.factors[k];
            return factorLabels[k] + " " + (points == null ? "자료 없음" : points.toFixed(1));
          }).join("   ·   ")}</Text>}
          {result.market === "US" ? <>
            <Text selectable style={s.text}>{usSharesLine(c)}</Text>
            <Text style={s.note}>종가 기준일 {c.closeDay ?? "미확인"}{c.buyingPowerCheckedAt ? " · KIS 조회 " + stamp(c.buyingPowerCheckedAt) : ""}</Text>
          </> :
            c.closeDay ? <Text style={s.note}>종가 기준일 {c.closeDay}</Text> : null}
          <Text style={s.note}>등락률 {c.changePct}% · 거래량 {c.volume?.toLocaleString("ko-KR") ?? "미확인"} · {c.held == null ? "보유 수량 미확인" : "보유 " + c.held + "주"}</Text>
          {c.risk ? <Text style={[s.note, {color: theme.danger}]}>매수 제외 · {c.risk.join(", ")}</Text> : null}
        </View>
      ))}
      {candidates.length > 10 && (
        <Button secondary onPress={() => setExpanded(!expanded)}>
          {expanded ? "상위 10개만 보기" : "후보 전체 보기"}
        </Button>
      )}
      <Button secondary onPress={() => setShowInput(!showInput)}>
        {showInput ? "GPT 입력 접기" : "GPT에 전달할 프롬프트와 입력 보기"}
      </Button>
      {showInput && (
        <>
          <Text style={s.label}>프롬프트</Text>
          <Text selectable style={s.text}>{result.instructions}</Text>
          <Text style={s.label}>종목·시장 데이터</Text>
          <Text selectable style={s.text}>{JSON.stringify(result.input, null, 2)}</Text>
        </>
      )}
    </Box>
  );
}

function RuleEditor({index, rule, disabled, onChange, onDelete}: {
  index: number; rule: RuleForm; disabled: boolean; onChange: (rule: RuleForm) => void; onDelete: () => void;
}) {
  const [menu, setMenu] = useState<"field" | "op" | null>(null);
  return (
    <View style={s.rule}>
      <Text style={s.label}>조건 {index + 1}</Text>
      <View style={s.options}>
        <Button secondary disabled={disabled} onPress={() => setMenu(menu === "field" ? null : "field")}>{ruleLabels[rule.field] + " ▾"}</Button>
        <TextInput accessibilityLabel={"조건 " + (index + 1) + " 비교값"} style={[s.input, s.ruleValue]}
          placeholderTextColor={theme.muted} placeholder="비교값" value={rule.value} editable={!disabled} onChangeText={value => onChange({...rule, value})} />
        <Button secondary disabled={disabled} onPress={() => setMenu(menu === "op" ? null : "op")}>{operatorLabels[rule.op] + " ▾"}</Button>
        <Button secondary disabled={disabled} onPress={onDelete}>삭제</Button>
      </View>
      {menu && <View style={s.options}>
        {menu === "field" ? (Object.keys(ruleLabels) as RuleForm["field"][]).map(field => (
          <Button key={field} secondary={field !== rule.field} selected={field === rule.field} disabled={disabled}
            onPress={() => { onChange({...rule, field}); setMenu(null); }}>{ruleLabels[field]}</Button>
        )) : (Object.keys(operatorLabels) as RuleForm["op"][]).map(op => (
          <Button key={op} secondary={op !== rule.op} selected={op === rule.op} disabled={disabled}
            onPress={() => { onChange({...rule, op}); setMenu(null); }}>{operatorLabels[op]}</Button>
        ))}
      </View>}
    </View>
  );
}

function MarketEditor({market, session, onExpired, active, fixture}: OwnerProps & {market: StrategyMarket}) {
  const ready=useApprovalReady();
  const [saved, setSaved] = useState<StrategyRecord | null>(null);
  const [form, setForm] = useState<StrategyForm | null>(null);
  const [result, setResult] = useState<Preview | null>(null);
  const [decision, setDecision] = useState<DecisionTest | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | "preview" | "test" | null>("load");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const sequence = useRef(0);
  const newRuleId = useRef(0);
  const submitting = useRef(false);
  const viewEpoch = useRef(0);
  const base = "/api/strategy/" + market;
  const failure = useCallback((e: unknown, saving = false) => {
    if (e instanceof HttpError && e.status === 401) {
      onExpired(e.message);
    } else if (saving && e instanceof HttpError && e.status === 409) {
      setConflict(true);
      setError(e.message + " 입력한 내용을 복사한 뒤 최신 저장본을 불러와 다시 편집하세요.");
    } else {
      setError(e instanceof Error ? e.message : "전략 요청을 처리할 수 없습니다.");
    }
  }, [onExpired]);
  const load = useCallback(async () => {
    const id = ++sequence.current;
    setBusy("load");
    setError("");
    try {
      const record = await request<StrategyRecord>(session.base, base, session.token);
      if (sequence.current !== id) return;
      setSaved(record);
      setForm(toForm(record.settings));
      setResult(null);
      setDecision(null);
      setConflict(false);
      setNotice("");
    } catch (e) {
      if (sequence.current === id) failure(e);
    } finally {
      if (sequence.current === id) setBusy(null);
    }
  }, [base, session.base, session.token, failure]);
  useEffect(() => {
    void load();
    return () => { sequence.current++; };
  }, [load]);
  useEffect(() => {
    if (!active) {
      viewEpoch.current++;
      setDecision(null);
      setResult(null);
    }
  }, [active]);

  function edit<K extends keyof StrategyForm>(key: K, value: StrategyForm[K]) {
    setForm(prev => prev && {...prev, [key]: value});
    setResult(null);
    setDecision(null);
    setNotice("");
    if (!conflict) setError("");
  }
  if (!saved || !form) return (
    <Box title={marketLabels[market] + " 전략"}>
      <Text style={error ? s.error : s.note}>{error || "저장된 전략을 불러오는 중입니다."}</Text>
      {error ? <Button secondary disabled={!!busy} onPress={() => void load()}>다시 불러오기</Button> : null}
    </Box>
  );
  const parsed = parseForm(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(saved.settings));
  async function submit(action: "save" | "preview" | "test") {
    if(action==="save"&&!ready){setError(approvalWait);return;}
    if (!saved || !parsed.settings || busy || submitting.current || !active) return;
    submitting.current = true;
    const id = ++sequence.current;
    const view = viewEpoch.current;
    if (action === "test") setDecision(null);
    setBusy(action);
    setNotice("");
    if (!conflict) setError("");
    try {
      if (action === "save") {
        const record = await request<StrategyRecord>(session.base, base, session.token, {
          expectedVersion: saved.version, settings: parsed.settings,
        });
        if (sequence.current !== id) return;
        setSaved(record);
        setForm(toForm(record.settings));
        setConflict(false);
        setNotice(marketLabels[market] + " 전략 버전 " + record.version + "을 저장했습니다.");
      } else if (action === "preview") {
        const preview = await request<Preview>(session.base, base + "/preview", session.token, {settings: parsed.settings});
        if (sequence.current !== id || viewEpoch.current !== view) return;
        setResult(preview);
      } else {
        const test = await request<DecisionTest>(session.base, base + "/test", session.token, {settings: parsed.settings, confirmed: true});
        if (sequence.current !== id || viewEpoch.current !== view) return;
        setDecision(test);
      }
    } catch (e) {
      if (sequence.current === id && (action === "save" || viewEpoch.current === view)) failure(e, action === "save");
    } finally {
      submitting.current = false;
      if (sequence.current === id) setBusy(null);
    }
  }
  const locked = busy !== null;
  return (
    <View style={s.sections}>
      <Box title={marketLabels[market] + " 1차 후보 선정"}>
        <Text style={s.note}>저장 버전 {saved.version}{saved.updatedAt ? " · " + stamp(saved.updatedAt) : ""}{dirty ? " · 수정 중" : ""}</Text>
        <Text style={s.label}>정렬 기준</Text>
        <View style={s.options}>
          {rankKeys.map(key => (
            <Button key={key} selected={form.ranking === key} secondary={form.ranking !== key} disabled={locked} onPress={() => edit("ranking", key)}>
              {rankingLabels[key]}
            </Button>
          ))}
        </View>
        {form.ranking === "weighted" && <WeightEditor market={market} value={form.scoring} disabled={locked}
          onChange={value => edit("scoring", value)} />}
        <Text style={s.label}>보유 종목 우선</Text>
        <View style={s.options}>
          {[true, false].map(value => (
            <Button key={String(value)} selected={form.preferHeld === value} secondary={form.preferHeld !== value} disabled={locked} onPress={() => edit("preferHeld", value)}>
              {value ? "사용" : "사용 안 함"}
            </Button>
          ))}
        </View>
        <View style={s.fields}>
          {numericFields.map(([key, label]) => (
            <View key={key} style={s.field}>
              <Text style={s.label}>{label}</Text>
              <TextInput accessibilityLabel={label} value={form[key]} style={s.input}
                placeholderTextColor={theme.muted} placeholder={key === "limit" || key === "maxAgeDays" ? undefined : "제한 없음"}
                onChangeText={text => edit(key, text)} editable={!locked} />
            </View>
          ))}
        </View>
      </Box>
      <Box title="추가 선정 조건">
        <Text style={s.note}>기본 등락률·거래량 필터를 통과한 종목에 적용합니다. 가격과 추정 거래대금의 단위는 {market === "KR" ? "원" : "미국 달러"}입니다.</Text>
        <View style={s.options}>
          {(["all", "any"] as const).map(mode => (
            <Button key={mode} disabled={locked} selected={form.ruleMatch === mode} secondary={form.ruleMatch !== mode}
              onPress={() => edit("ruleMatch", mode)}>{mode === "all" ? "모든 조건 충족" : "하나 이상 충족"}</Button>
          ))}
        </View>
        {form.rules.map((rule, index) => (
          <RuleEditor key={rule.id} index={index} rule={rule} disabled={locked}
            onChange={updated => edit("rules", form.rules.map(current => current.id === updated.id ? updated : current))}
            onDelete={() => edit("rules", form.rules.filter(current => current.id !== rule.id))} />
        ))}
        <Button secondary disabled={locked || form.rules.length >= 16} onPress={() => edit("rules", [...form.rules, {
          id: "draft-" + (++newRuleId.current), field: "close", op: "gte", value: "",
        }])}>조건 추가</Button>
      </Box>
      <Box title="GPT 매매 판단 프롬프트">
        <TextInput accessibilityLabel="GPT 매매 판단 프롬프트" style={[s.input, s.prompt]} multiline
          editable={!locked} value={form.prompt} onChangeText={text => edit("prompt", text)} />
        <Text style={s.note}>{form.prompt.length.toLocaleString("ko-KR")} / 4,000자</Text>
        <Text style={s.label}>개인 고려사항</Text>
        <TextInput accessibilityLabel="개인 고려사항" style={[s.input, s.considerations]} multiline
          placeholderTextColor={theme.muted} placeholder="GPT가 매매 판단에 함께 고려할 사항" editable={!locked} value={form.considerations}
          onChangeText={text => edit("considerations", text)} />
        <Text style={s.note}>프롬프트에 함께 전달 · {form.considerations.length.toLocaleString("ko-KR")} / 2,000자</Text>
      </Box>
      <Box title="검증 및 저장">
        <Text style={s.note}>미리보기는 입력 중인 조건과 저장된 시장 자료를 사용합니다. GPT 호출과 주문은 발생하지 않습니다.</Text>
        <Text style={s.note}>{fixture ? "합성 판단 테스트는 예시 응답을 사용합니다." : "GPT 판단 테스트를 누르면 등록 모델을 호출하며 API 비용이 발생할 수 있습니다."} 판단 결과는 이 화면에만 표시되며 주문은 발생하지 않습니다.</Text>
        <Text style={s.note}>저장한 설정은 이 시장에서 다음에 시작하는 장전 판단에 적용됩니다.</Text>
        {parsed.error || error ? <Text accessibilityRole="alert" style={s.error}>{parsed.error || error}</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" style={s.text}>{notice}</Text> : null}
        <View style={s.options}>
          <Button secondary disabled={locked || !!parsed.error} onPress={() => void submit("preview")}>
            {busy === "preview" ? "후보 조회 중" : "후보 미리보기"}
          </Button>
          <Button secondary disabled={locked || !!parsed.error} onPress={() => void submit("test")}>
            {busy === "test" ? "판단 테스트 중" : fixture ? "합성 판단 테스트" : "GPT 판단 테스트"}
          </Button>
          <Button disabled={locked || !!parsed.error || !dirty || conflict} onPress={() => void submit("save")}>
            {busy === "save" ? "저장 중" : marketLabels[market] + " 전략 저장"}
          </Button>
          {(conflict || !dirty) && (
            <Button secondary disabled={locked} onPress={() => void load()}>
              {conflict ? "입력 대신 최신 저장본 불러오기" : "저장본 다시 조회"}
            </Button>
          )}
        </View>
      </Box>
      {result && <PreviewResult result={result} />}
      {decision && <Box title={decision.simulated ? "합성 판단 테스트 결과" : "GPT 판단 테스트 결과"}>
        <Text style={s.note}>{marketLabels[decision.market]} 거래일 {decision.day} · {decision.model} · {decision.picks.length}종목</Text>
        {decision.blocked && decision.excluded ? <Text style={s.note}>구매력으로 보류 {decision.blocked}건 · 미확인 {decision.excluded.unknown} · 수량 초과 {decision.excluded.quantity} · 예산 초과 {decision.excluded.budget}</Text> : null}
        {decision.feedbackUsed ? <Text selectable style={s.note}>반영한 피드백 · {decision.feedbackUsed}</Text> : null}
        {decision.holdReasons && !decision.picks.length ? <>
          <Text selectable style={s.note}>매수 보류 · {decision.holdReasons.buy || "모델 사유 미제공"}</Text>
          <Text selectable style={s.note}>매도 보류 · {decision.holdReasons.sell || "모델 사유 미제공"}</Text>
        </> : null}
        {decision.aiGate && (decision.aiGate.status === "reduced" || decision.aiGate.status === "stopped") ? <Text style={s.note}>{decision.aiGate.reason}</Text> : null}
        {decision.picks.length === 0 ? <Text style={s.text}>{decision.blocked ? "구매력 검사를 통과한 제안이 없습니다." : "매수·매도 제안이 없습니다."}</Text> : decision.picks.map(pick => (
          <View key={pick.ref} style={s.candidate}>
            <Text selectable style={s.label}>{pick.company} · {pick.symbol} · {pick.side === "buy" ? "매수" : "매도"} {pick.quantity}주{pick.gate === "stopped" ? " (정지 · 주문 안 함)" : pick.gate === "reduced" ? " (절반 적용)" : ""}</Text>
            <Text style={s.note}>지정가 {pick.price.toLocaleString("ko-KR", {maximumFractionDigits: 4})}{market === "KR" ? "원" : " USD"} · 기준 종가 대비 {pick.limitPct}%</Text>
            <Text selectable style={s.text}>{pick.reason}</Text>
          </View>
        ))}
      </Box>}
    </View>
  );
}

export function StrategySettings(props: OwnerProps & {target?:StrategyMarket}) {
  const [market, setMarket] = useState<StrategyMarket>(props.target??"KR");
  const [openedUS, setOpenedUS] = useState(props.target==="US");
  useEffect(()=>{
    if(!props.active||!props.target)return;
    if(props.target==="US")setOpenedUS(true);
    setMarket(props.target);
  },[props.active,props.target]);
  return (
    <View style={s.sections}>
      <View style={s.options}>
        {marketKeys.map(key => (
          <Button key={key} selected={market === key} secondary={market !== key} onPress={() => {
            setMarket(key);
            if (key === "US") setOpenedUS(true);
          }}>{marketLabels[key] + " 전략"}</Button>
        ))}
      </View>
      {marketKeys.filter(key => key === "KR" || openedUS).map(key => (
        <View key={key} style={market === key ? undefined : s.hidden}>
          <MarketEditor {...props} active={props.active && market === key} market={key} />
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  sections: {gap: 14}, hidden: {display: "none"},
  fields: {flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 8},
  field: {minWidth: 180, flexGrow: 1, flexBasis: "28%", gap: 5},
  factor: {gap: 6, backgroundColor: theme.panel2, padding: 12, borderRadius: 8},
  spread: {flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap"},
  score: {color: theme.mint, fontSize: 14, fontWeight: "600"},
  track: {height: 4, borderRadius: 2, backgroundColor: theme.field, overflow: "hidden"},
  fill: {height: 4, borderRadius: 2, backgroundColor: theme.mint},
  options: {flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 3},
  label: {color: theme.text, fontSize: 14, fontWeight: "600"},
  input: {minHeight: 40, backgroundColor: theme.field, borderColor: theme.fieldBorder, borderWidth: 1, borderRadius: 5,
    color: theme.text, paddingHorizontal: 11, paddingVertical: 8, fontSize: 15},
  prompt: {minHeight: 145, textAlignVertical: "top"},
  considerations: {minHeight: 80, textAlignVertical: "top"},
  rule: {borderTopWidth: 1, borderColor: theme.border, paddingTop: 8, gap: 4},
  ruleValue: {width: 105},
  note: {color: theme.muted, fontSize: 13, lineHeight: 20},
  text: {color: theme.text, fontSize: 14, lineHeight: 21},
  error: {color: theme.danger, fontSize: 14},
  candidate: {paddingTop: 6, borderTopWidth: 1, borderColor: theme.border},
});
