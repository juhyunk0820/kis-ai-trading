import { theme } from "./theme";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";
import { MarketSignals } from "./MarketSignals";
import { useApprovalReady, approvalWait } from "./ApprovalGate";
import { checksText, decisionText, evidenceText, intentLine, routerOwns, gradeText, money, num, outcomeParts, rejectReasons, signed, tabs, type Signal } from "./signals-text";

// 시그널, matching web/signals.js: 시장 신호 and 신호 성적표 first, then proposals from strategies switched on. Adopting creates an order candidate; rejecting records a reason.
type Tab = (typeof tabs)[number][0];
type Data = { items: Signal[]; counts: Record<string, number>; note: string };
const tone = (v: number | null | undefined) => (v == null || v === 0 ? theme.text : v > 0 ? theme.up : theme.down);
const expiry = (t: string) => new Date(t).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

export function SignalsView({ session, onExpired, onChart }: { session: Session; onExpired: () => void; onChart: (market:"KR"|"US",symbol:string,name:string) => void }) {
  const ready = useApprovalReady();
  const [tab, setTab] = useState<Tab>("market");
  const strategyTab = tab !== "market" && tab !== "score";
  const [market, setMarket] = useState<"" | "KR" | "US">("");
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const expired = useRef(onExpired); expired.current = onExpired;
  const call = useCallback(async <T,>(path: string, body?: unknown) => {
    try { return await request<T>(session.base, path, session.token, body); }
    catch (e) { if (e instanceof HttpError && e.status === 401) expired.current(); throw e; }
  }, [session.base, session.token]);
  const load = useCallback(async () => {
    setError("");
    if (tab === "market" || tab === "score") return;
    try { setData(await call<Data>("/api/signals?tab=" + tab + (market ? "&market=" + market : ""))); }
    catch (e) { setError(e instanceof Error ? e.message : "조회 실패"); }
  }, [call, tab, market]);
  useEffect(() => { setData(null); void load(); }, [load]);

  async function decide(id: string, body: {decision: "adopt" | "reject"; quantity?: number; price?: number; reason?: string}, done: (r: { tradingDate: string }) => string) {
    if (body.decision === "adopt" && !ready) {
      setNotice("");
      setError(approvalWait);
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await call<{ tradingDate: string }>("/api/signals/" + id, body);
      setEditing(null); setRejecting(null); setNotice(done(r)); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "처리 실패"); } finally { setBusy(false); }
  }
  const adopt = (x: Signal, edited: boolean) => decide(x.id, edited ? { decision: "adopt", quantity: Number(quantity), price: Number(price) } : { decision: "adopt" },
    (r) => "채택했습니다. " + r.tradingDate + " 주문 후보로 등록했습니다.");
  const reject = (x: Signal, reason: string) => decide(x.id, { decision: "reject", reason }, () => "거절 이유를 기록했습니다. 사후 수익은 계속 채점합니다.");

  function card(x: Signal) {
    const outcomes = outcomeParts(x.outcomes);
    return (
      <View key={x.id} style={s.card}>
        <View style={s.split}>
          <Text style={s.title}><Text style={[s.badge, x.side === "buy" ? s.buy : s.sell]}> {x.side === "buy" ? "매수" : "매도"} </Text> {x.name} <Text style={s.muted}>{x.symbol}</Text></Text>
          <Text style={s.muted}>일봉 {x.barDay} 마감 기준</Text>
        </View>
        <Text style={s.muted}>{x.strategyName} v{x.version} · {gradeText(x)}</Text>
        <View style={s.numbers}>
          {([["기준가", money(x.referencePrice, x.market)], ["제안 지정가", money(x.limitPrice, x.market)], ["수량", x.quantity ? num(x.quantity, 0) + "주" : "—"],
            ["금액", x.quantity ? money(x.quantity * x.limitPrice, x.market) : "수량은 채택할 때 정함"]] as const).map(([label, value]) => (
            <View key={label} style={s.number}><Text style={s.muted}>{label}</Text><Text style={s.value}>{value}</Text></View>))}
        </View>
        <Text style={s.text}>{x.reason} <Text style={s.muted}>{x.checks?.length ? checksText(x.checks) : evidenceText(x.evidence)}</Text></Text>
        {x.intentMode ? <Text style={[s.text, { color: theme.mint }]}>{intentLine(x)}</Text> : null}
        {x.risk?.length ? <Text style={s.risk}>위험 공시·지정: {x.risk.map((f) => f.label + (f.date ? " " + f.date : "")).join(", ")}. 자동 매수에서는 빠지는 종목입니다. 채택은 직접 판단하세요.</Text> : null}
        <Text style={s.muted}>주문일 {x.tradingDate} · 유효 기한 {expiry(x.expiresAt)}</Text>
        {x.status === "open" && !routerOwns(x) ? (
          editing === x.id ? (
            <View style={s.row}>
              <Text style={s.muted}>수량</Text>
              <TextInput accessibilityLabel="수량" keyboardType="numeric" value={quantity} onChangeText={setQuantity} style={s.input} />
              <Text style={s.muted}>지정가</Text>
              <TextInput accessibilityLabel="지정가" keyboardType="numeric" value={price} onChangeText={setPrice} style={s.input} />
              <Button disabled={busy} onPress={() => void adopt(x, true)}>이 조건으로 채택</Button>
              <Button secondary onPress={() => setEditing(null)}>취소</Button>
            </View>
          ) : rejecting === x.id ? (
            <View style={s.row}>
              <Text style={s.muted}>거절 이유</Text>
              {Object.entries(rejectReasons).map(([key, label]) => <Button key={key} secondary disabled={busy} onPress={() => void reject(x, key)}>{label}</Button>)}
              <Button secondary onPress={() => setRejecting(null)}>취소</Button>
            </View>
          ) : (
            <View style={s.row}>
              {x.quantity ? <Button disabled={busy} onPress={() => void adopt(x, false)}>채택하기</Button> : null}
              <Button secondary onPress={() => { setEditing(x.id); setRejecting(null); setQuantity(x.quantity ? String(x.quantity) : ""); setPrice(String(x.limitPrice)); }}>
                {x.quantity ? "수량/가격 바꿔 채택" : "수량 정해 채택"}</Button>
              <Button secondary onPress={() => { setRejecting(x.id); setEditing(null); }}>거절</Button>
              <Button secondary onPress={()=>onChart(x.market,x.symbol,x.name)}>차트 보기</Button>
            </View>
          )
        ) : (
          <>
            <Text style={s.muted}>{decisionText(x)}</Text>
            <Text style={s.muted}>시그널 이후 {outcomes ? outcomes.map((o, i) => (
              <Text key={o.label}>{i ? " · " : ""}{o.label} <Text style={{ color: tone(o.value) }}>{signed(o.value)}</Text></Text>)) : "사후 수익 집계 전"}</Text>
          </>
        )}
      </View>
    );
  }

  const open = data?.counts?.open;
  return (
    <Box title="시그널">
      <View style={s.split}>
        <View style={s.row}>{tabs.map(([key, label]) => (
          <Button key={key} secondary={tab !== key} selected={tab === key} onPress={() => { setTab(key); setNotice(""); }}>{label + (key === "today" && open ? " " + open : "")}</Button>))}</View>
        {strategyTab ? <View style={s.row}>{([["", "전체"], ["KR", "국내"], ["US", "미국"]] as const).map(([key, label]) => (
          <Button key={label} secondary={market !== key} selected={market === key} onPress={() => setMarket(key)}>{label}</Button>))}
          <Button secondary onPress={() => void load()}>새로고침</Button></View> : null}
      </View>
      {!strategyTab ? <MarketSignals tab={tab as "market" | "score"} call={(path) => call(path)} onChart={onChart} /> : <>
      <Text style={s.muted}>{data?.note ?? ""} · 직접 채택한 시그널은 지시 주문입니다. 모의계좌에서는 자율 주문 일시중지 중에도 정규장에 검사 후 전송될 수 있습니다. 비상 정지는 모든 신규 주문을 막습니다. 실전은 시장·후보에서 추가 승인이 필요합니다.</Text>
      {notice ? <Text accessibilityRole="alert" style={s.notice}>{notice}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      {!data ? <Text style={s.muted}>시그널을 불러오는 중입니다.</Text> : data.items.length ? <View style={s.cards}>{data.items.map(card)}</View> :
        <Text style={s.muted}>{tab === "today" ? "지금 판단할 시그널이 없습니다. 전략 결과에서 \"시그널로 켜기\"를 누르면 장 마감 뒤 이곳에 나타납니다." : "해당하는 시그널이 없습니다."}</Text>}
      </>}
    </Box>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 6 },
  split: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 },
  card: { minWidth: 380, flexGrow: 1, flexBasis: 420, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 12, gap: 6, backgroundColor: theme.panel2 },
  title: { color: theme.text, fontWeight: "700", fontSize: 15 },
  badge: { fontSize: 12, fontWeight: "700", borderRadius: 4, overflow: "hidden" },
  buy: { color: theme.up, backgroundColor: "rgba(242,97,109,0.2)" },
  sell: { color: theme.down, backgroundColor: "rgba(92,155,255,0.2)" },
  numbers: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  number: { minWidth: 100, flexGrow: 1, gap: 2 },
  value: { color: theme.text, fontSize: 15, fontWeight: "700" },
  text: { color: theme.text, fontSize: 13, lineHeight: 20 },
  muted: { color: theme.muted, fontSize: 12 },
  risk: { color: theme.focus, fontSize: 12 },
  notice: { color: theme.mint, marginVertical: 6 },
  error: { color: theme.up, marginVertical: 6 },
  input: { color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: theme.nav, width: 110 },
});
