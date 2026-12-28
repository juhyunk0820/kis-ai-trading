import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { HttpError, request, type Session } from "./connection";
import { Box, Button } from "./controls";
import { money, pct } from "./evaluation-text";
import { draftFor, navEndpoint, navPath, prepareReview, timings, type NavDraft, type NavPage } from "./nav-review";
import { when } from "./ontology-text";
import { theme } from "./theme";

const won = (n:number | null) => money(n, "KR");
const rate = (n:number | null) => n == null ? "—" : n.toLocaleString("ko-KR",{maximumFractionDigits:6}) + "원";

function Period({ period:p }: { period:NavPage["period"] }) {
  return <Box title="계좌 전체 · 연속 확인 구간">
    {!p ? <Text style={s.warn}>확인된 연속 평가일이 부족해 구간 성과를 보류합니다.</Text> : <>
      <Text style={s.note}>{p.from} ~ {p.to} KST · 수동 거래 포함 · 선택일 기준</Text>
      <View style={s.row}>
        <Text style={s.em}>순손익 {won(p.netPnlKrw)}</Text>
        <Text style={s.em}>수익률 {pct(p.returnPct)}</Text>
        <Text style={s.body}>최대 낙폭 {pct(p.drawdownPct)}</Text>
      </View>
      <Text style={s.body}>수수료 {won(p.feesKrw)} · 세금 {won(p.taxKrw)} · 외부 순입출금 {won(p.externalKrw)}</Text>
      {p.reason && <Text style={s.warn}>{p.reason}</Text>}
    </>}
    <Text style={s.note}>이 구간은 일별 명세를 반영합니다. 성과 집계 탭은 발행한 평가본 기준이며 개별 매도 실현손익은 비용 차감 전입니다.</Text>
  </Box>;
}

function History({ history }: { history:NavPage["history"] }) {
  const [more, setMore] = useState(false);
  if (!history.length) return null;
  return <Box title={"명세 확인 이력 · " + history.length + "건"}>
    {(more ? history : history.slice(0,1)).map(h => <View key={h.revision} style={s.record}>
      <Text style={s.em}>{h.revision}판 · {when(h.reviewedAt)}</Text>
      <Text style={s.body}>순자산 {won(h.navKrw)} · 수수료 {won(h.feesKrw)} · 세금 {won(h.taxKrw)} · 미반영 {won(h.outstandingKrw)}</Text>
      <Text style={s.note}>입금 {won(h.depositKrw)} · 출금 {won(h.withdrawalKrw)} · 시점 {timings[h.timing]} · {h.usdExposure ? "1 USD = " + rate(h.fx) : "달러 자산 없음"}</Text>
    </View>)}
    {history.length > 1 && <Button secondary onPress={() => setMore(!more)}>{more ? "이력 접기" : "이전 판 모두 보기"}</Button>}
  </Box>;
}

type Access = { session:Session; onExpired:(message:string)=>void };
export function NavReview({ session, onExpired }:Access) {
  const [page,setPage] = useState<NavPage | null>(null);
  const [draft,setDraft] = useState<NavDraft | null>(null);
  const [day,setDay] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const generation = useRef(0);
  const inFlight = useRef(false);

  async function refresh(target?:string, save = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    const id = ++generation.current;
    let sent = false;
    setBusy(true); setNotice(""); setError("");
    try {
      const path = navPath(target);
      let message = "", problem = "", result:NavPage;
      if (save && page && draft) {
        const payload = prepareReview(page,draft,confirmed);
        sent = true;
        try {
          result = await request<NavPage>(session.base,navEndpoint,session.token,payload);
          message = page.day + " 명세를 " + result.revision + "판으로 저장했습니다.";
        } catch (e) {
          if (!(e instanceof HttpError && e.status === 409) || id !== generation.current) throw e;
          problem = "평가 자료나 확인 이력이 바뀌어 저장하지 않았습니다. 다시 조회한 내용을 확인하세요.";
          result = await request<NavPage>(session.base,path,session.token);
        }
      } else result = await request<NavPage>(session.base,path,session.token);
      if (id !== generation.current) return;
      if (!result || !Array.isArray(result.history) || (target && result.day !== target))
        throw Error("선택한 평가일의 명세를 확인할 수 없습니다.");
      setDraft(result.valuation ? draftFor(result) : null);
      setPage(result); setDay(result.day ?? ""); setNotice(message); setError(problem); setConfirmed(false);
    } catch (e) {
      if (id !== generation.current) return;
      if (e instanceof HttpError && e.status === 401) return onExpired(e.message);
      if (sent) setConfirmed(false);
      const unknown = sent && (!(e instanceof HttpError) || e.status >= 500);
      setError(unknown ? "저장 결과를 확인하지 못했습니다. 재입력 전에 해당 날짜를 조회해 이력을 확인하세요." :
        e instanceof Error ? e.message : "명세를 확인할 수 없습니다.");
    } finally {
      if (id === generation.current) { inFlight.current = false; setBusy(false); }
    }
  }

  useEffect(() => {
    void refresh();
    return () => { generation.current++; inFlight.current = false; };
  }, [session]);

  function edit(patch:Partial<NavDraft>) {
    setDraft(d => d && {...d,...patch});
    setConfirmed(false); setError(""); setNotice("");
  }
  const v = page?.valuation;
  const locked = busy || day !== page?.day;
  function field(key:Exclude<keyof NavDraft,"timing" | "usdExposure">, label:string, fixed = false) {
    return <View style={s.field}>
      <Text style={s.note}>{label}{fixed ? " · KIS" : ""}</Text>
      <TextInput accessibilityLabel={label} style={[s.input, fixed && s.fixed]}
        editable={!fixed && !locked} value={draft?.[key] ?? ""} onChangeText={value => edit({[key]:value})} />
    </View>;
  }
  return <>
    <Box title="일별 명세 · 모의계좌">
      <Text style={s.note}>한국 시간으로 하루가 끝난 뒤 마지막 계좌 평가를 증권사 명세와 대조합니다. 입력값은 성과 평가에만 사용합니다.</Text>
      <View style={s.row}>
        <Button secondary disabled={busy || !page?.previous} onPress={() => void refresh(page!.previous!)}>이전 평가일</Button>
        <TextInput style={[s.input,s.date]} accessibilityLabel="평가일" placeholder="YYYY-MM-DD" placeholderTextColor={theme.muted}
          editable={!busy} value={day} onChangeText={d => { setDay(d); setConfirmed(false); setError(""); setNotice(""); }} />
        <Button disabled={busy} onPress={() => void refresh(day.trim())}>조회</Button>
        <Button secondary disabled={busy || !page?.next} onPress={() => void refresh(page!.next!)}>다음 평가일</Button>
        <Button secondary disabled={busy} onPress={() => void refresh()}>최근 평가일</Button>
      </View>
      {busy && <Text accessibilityLiveRegion="polite" style={s.note}>명세를 확인하고 있습니다.</Text>}
      {!!notice && <Text accessibilityLiveRegion="polite" style={s.em}>{notice}</Text>}
      {!!error && <Text accessibilityRole="alert" style={s.warn}>{error}</Text>}
      {page && !v && <Text style={s.warn}>완료된 계좌 평가 기록이 없어 입력할 수 없습니다.</Text>}
    </Box>
    {page && v && draft && <>
      <Period period={page.period} />
      <Box title={page.day + " · " + (page.history.length ? page.revision + "판 정정" : "명세 확인")}>
          {v.previousAt && <Text style={s.note}>직전 평가 {when(v.previousAt.replace(/(\.\d{3})\d+Z$/, "$1Z"))} 이후</Text>}
          <Text style={s.body}>평가 시각 {when(v.at.replace(/(\.\d{3})\d+Z$/, "$1Z"))}</Text>
        {page.revision > 0 && !page.history.length && <Text style={s.warn}>이전 명세의 평가 시각과 일치하지 않습니다. 새 평가 기준으로 다시 대조하세요.</Text>}
        <Text style={s.note}>원화 금액은 소수 둘째 자리까지 입력하세요. 발생하지 않은 항목은 직접 0을 입력합니다.</Text>
        <View style={s.row}>
          {field("navKrw","전체 순자산 (원)",v.navKrw !== null)}
          {field("feesKrw","기간 수수료 (원)")}
          {field("taxKrw","기간 세금 (원)")}
          {field("outstandingKrw","미반영 비용 잔액 (원)")}
        </View>
        <Text style={s.note}>수수료와 세금은 직전 평가 이후 합계입니다. 미반영 비용은 현재 순자산에서 아직 빠지지 않은 수수료와 세금의 누계 잔액입니다. 모두 반영됐다면 0을 입력하세요.</Text>
        <View style={s.row}>
          {field("depositKrw","외부 입금 (원)")}
          {field("withdrawalKrw","외부 출금 (원)")}
        </View>
        <Text style={s.note}>직전 평가 이후 입금과 출금을 각각 양수로 입력하세요. 계좌 내부 환전은 제외합니다. 입출금이 모두 0원이면 ‘없음’, 마지막 평가 직전에만 입출금했다면 ‘기말’을 선택하세요.</Text>
        <View style={s.row}>
          <Text style={s.body}>입출금 시점</Text>
          {(Object.keys(timings) as (keyof typeof timings)[]).map(t =>
            <Button key={t} disabled={locked} secondary={draft.timing !== t} selected={draft.timing === t}
              onPress={() => edit({timing:t})}>{timings[t]}</Button>)}
          {draft.timing === "intraday" && <Text style={s.warn}>장중 입출금이 있는 구간은 수익률을 보류합니다.</Text>}
        </View>
        <View style={s.row}>
          <Text style={s.body}>달러 자산{v.usdExposure !== null ? " · KIS" : ""}</Text>
          {v.usdExposure !== null ? <Text style={s.em}>{v.usdExposure ? "있음" : "없음"}</Text> :
            [true,false].map(flag => <Button key={String(flag)} disabled={locked} secondary={draft.usdExposure !== flag}
              selected={draft.usdExposure === flag} onPress={() => edit({usdExposure:flag})}>{flag ? "있음" : "없음"}</Button>)}
          {draft.usdExposure && field("fx","1달러당 환율 (원)",v.fx !== null)}
        </View>
        <View style={s.row}>
          <Button disabled={locked} secondary={!confirmed} selected={confirmed} onPress={() => setConfirmed(!confirmed)}>
            {confirmed ? "명세 대조 완료" : "증권사 명세와 일치함을 확인"}
          </Button>
          <Button disabled={locked || !confirmed} onPress={() => void refresh(page.day!,true)}>
            {page.revision ? "정정 이력 저장" : "명세 저장"}
          </Button>
        </View>
        {!!error && <Text style={s.warn}>{error}</Text>}
      </Box>
      <History key={page.day} history={page.history} />
    </>}
  </>;
}

const s = StyleSheet.create({
  row:{ flexDirection:"row", alignItems:"center", flexWrap:"wrap", columnGap:10, rowGap:7, marginVertical:3 },
  field:{ flexBasis:170, flexGrow:1, gap:4 },
  record:{ borderTopWidth:1, borderColor:theme.border, paddingTop:8, gap:4 },
  input:{ backgroundColor:theme.field, color:theme.text, borderWidth:1, borderColor:theme.fieldBorder, borderRadius:5, paddingHorizontal:10, paddingVertical:7, minHeight:36 },
  fixed:{ color:theme.mint, backgroundColor:theme.panel2 },
  date:{ width:145 },
  body:{ color:theme.text, fontSize:14, lineHeight:21 },
  em:{ color:theme.mint, fontWeight:"700", fontSize:15 },
  note:{ color:theme.muted, fontSize:13, lineHeight:19 },
  warn:{ color:theme.focus, fontSize:14, lineHeight:20 },
});
