// 주문 제어, 운용 위임 한도, 실전 자율 운용, 자율 주문 제안 (docs/order-classes.md).
// 자율 주문 = 장전 AI 또는 채택 전략이 정한 주문. 건별 승인 없이 위임 한도 안에서 나가고, 넘으면 제안으로 남는다.
import { theme } from "./theme";
import {useApprovalReady, approvalWait} from "./ApprovalGate";
import React, { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Candidate, type Mandate, type Session, type Snapshot } from "./connection";

type Props = { data: Snapshot; session: Session; initial?:{action:"pause"|"halt";version:string};
  onDone: (message: string) => void; onFailure: (e: unknown) => void };
const marketNames: Record<string, string> = { KR: "국내", US: "미국" };
const limitText = (v: number | null, unit: string) =>
  v == null ? "제한 없음" : new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(v) + unit;

function Line({ left, sub, right }: { left: string; sub?: string; right: string }) {
  return (
    <View style={s.line}>
      <View style={s.flex}>
        <Text style={s.left}>{left}</Text>
        {!!sub && <Text style={s.sub}>{sub}</Text>}
      </View>
      <Text style={s.right}>{right}</Text>
    </View>
  );
}
function Secret({ value, onChange, label = "오너 비밀번호 재확인" }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <TextInput accessibilityLabel={label} secureTextEntry value={value} onChangeText={onChange}
      placeholder={label} placeholderTextColor={theme.muted} style={s.input} />
  );
}

/** The full terms the owner accepts: market, symbol, limit price with currency, and the order amount. */
export function proposalTerms(c: Pick<Candidate, "market" | "symbol" | "price" | "quantity">) {
  const currency = c.market === "US" ? "USD" : "원";
  const fmt = (v: number) => v.toLocaleString("ko-KR", { maximumFractionDigits: c.market === "US" ? 2 : 0 });
  return (c.market === "US" ? "미국" : "국내") + " · " + c.symbol + " · 지정가 " +
    (c.price == null ? "확인 필요" : fmt(c.price) + " " + currency + " · 주문금액 " + fmt(c.price * c.quantity) + " " + currency);
}

export function OrderControls({ data, session, onDone, onFailure, initial }: Props) {
  const ready=useApprovalReady();
  const owner = data.canManageStrategy === true;
  const live = data.mode === "live";
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"" | "pause" | "resume" | "halt" | "unhalt">(initial?.action??"");
  const [confirmedVersion,setConfirmedVersion] = useState<string|undefined>(initial?.version);
  const checkSecret = live && (confirm === "resume" || confirm === "unhalt");
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  // The mandate version the edit started from: a save against a newer version must conflict, not overwrite it.
  const [editVersion, setEditVersion] = useState<number | null>(null);
  const [markets, setMarkets] = useState<string[]>([]);
  const [secret, setSecret] = useState("");
  const [autoLive, setAutoLive] = useState(false);
  const [reviewing, setReviewing] = useState("");
  const [reviewVersion,setReviewVersion] = useState<string>();
  const proposals = data.candidates.filter((c) => c.proposal?.status === "pending");

  async function send(path: string, body: unknown, message: string) {
    if (busy) return;
    const stop=path==="/api/control"&&(confirm==="pause"||confirm==="halt");
    if (!stop&&!ready) { onFailure(new Error(approvalWait)); return; }
    setBusy(true);
    try {
      await request(session.base, path, session.token, body);
      setConfirm(""); setEditing(null); setAutoLive(false); setReviewing("");
      onDone(message);
    } catch (e) {
      onFailure(stop && !(e instanceof HttpError) ? new Error("정지 응답 미확인 · 연결 복구 후 주문 제어 상태를 확인하세요.") : e);
    } finally {
      setBusy(false);
      setSecret("");
    }
  }
  function startEdit(m: Mandate) {
    const str = (v: number | null) => (v == null ? "" : String(v));
    setMarkets(m.markets);
    setEditVersion(m.version);
    setEditing({
      krOrderMax: str(m.orderMax.KR), krDailyBuyMax: str(m.dailyBuyMax.KR),
      usOrderMax: str(m.orderMax.US), usDailyBuyMax: str(m.dailyBuyMax.US),
      maxWeightPct: str(m.maxWeightPct), dailyLossPct: str(m.dailyLossPct),
    });
  }
  function saveMandate() {
    if (!editing || editVersion === null) return;
    // Empty means no limit. Anything else must be a finite number: "-" or "1e" must not turn into "no limit".
    const bad: string[] = [];
    const n = (v: string | undefined, label: string) => {
      const t = (v ?? "").trim();
      if (t === "") return null;
      const x = Number(t.replaceAll(",", ""));
      if (!Number.isFinite(x) || x <= 0) bad.push(label);
      return x;
    };
    const body = {
      expectedVersion: editVersion, markets,
      orderMax: { KR: n(editing.krOrderMax, "국내 1건 최대 금액"), US: n(editing.usOrderMax, "미국 1건 최대 금액") },
      dailyBuyMax: { KR: n(editing.krDailyBuyMax, "국내 하루 최대 매수"), US: n(editing.usDailyBuyMax, "미국 하루 최대 매수") },
      maxWeightPct: n(editing.maxWeightPct, "종목당 최대 비중"), dailyLossPct: n(editing.dailyLossPct, "하루 손실 한도"),
    };
    if (bad.length) { onFailure(new Error(bad.join(", ") + "은(는) 0보다 큰 숫자이거나 비워 두어야 합니다.")); return; }
    void send("/api/mandate", {
      ...body,
      ...(live ? { password: secret } : {}),
    }, "위임 한도를 저장했습니다.");
  }
  const controlText = {
    pause: "장전 AI와 채택 전략의 자율 주문을 멈춥니다. AX에서 승인한 주문, 직접 채택한 시그널, 확인한 제안은 계속 전송될 수 있습니다.",
    resume: "장전 판단과 자율 주문을 다시 허용합니다.",
    halt: "신규 주문을 멈추고 기존 예약과 주문 카드를 만료시킵니다. 이미 전송한 주문은 계속 대사합니다.",
    unhalt: "지시 주문을 다시 받습니다. 자율 주문은 별도로 재개하세요.",
  };
  const controlName = { pause: "자율 주문 일시중지", resume: "자율 주문 재개", halt: "비상 정지", unhalt: "비상 정지 해제" };
  const field = (key: string, label: string) => (
    <View style={s.field} key={key}>
      <Text style={s.sub}>{label}</Text>
      <TextInput accessibilityLabel={label} keyboardType="numeric" value={editing?.[key] ?? ""} placeholder="비우면 제한 없음"
        placeholderTextColor={theme.muted} onChangeText={(v) => setEditing((old) => ({ ...(old ?? {}), [key]: v }))} style={s.input} />
    </View>
  );
  const m = data.mandate;
  return (
    <>
      <Box title="주문 제어">
        <Text style={s.note}>
          자율 주문 일시중지는 장전 AI와 채택 전략의 자율 주문을 막습니다. 비상 정지는 지시 주문을 포함한 모든 신규 주문을 막습니다.
        </Text>
        <Line left="자율 주문" sub="장전 AI · 자동 채택 전략" right={data.running ? "허용" : "일시중지"} />
        <Line left="비상 정지" sub="모든 신규 주문" right={data.halted ? "정지 중" : "해제"} />
        {confirm ? (
          <>
            <Text style={s.left}>{controlName[confirm]}</Text>
            <Text style={s.note}>{controlText[confirm]}</Text>
            {checkSecret && <Secret value={secret} onChange={setSecret} />}
            <View style={s.row}>
              <Button disabled={busy || (checkSecret && !secret)} onPress={() => void send("/api/control", { action: confirm, expectedVersion:confirmedVersion, ...(checkSecret ? {password: secret} : {}) }, controlName[confirm] + "을(를) 적용했습니다.")}>변경 확인</Button>
              <Button secondary disabled={busy} onPress={() => {setConfirm(""); setSecret("");}}>취소</Button>
            </View>
          </>
        ) : (
          <View style={s.row}>
            <Button secondary disabled={data.halted} onPress={() => {setSecret(""); setConfirmedVersion(data.settingsVersion); setConfirm(data.running ? "pause" : "resume");}}>
              {data.running ? "자율 주문 일시중지" : "자율 주문 재개"}
            </Button>
            <Button secondary onPress={() => {setSecret(""); setConfirmedVersion(data.settingsVersion); setConfirm(data.halted ? "unhalt" : "halt");}}>
              {data.halted ? "비상 정지 해제" : "비상 정지"}
            </Button>
          </View>
        )}
      </Box>
      {m && (
        <Box title="운용 위임 한도">
          <Text style={s.note}>자율 주문은 건별 승인 없이 이 한도 안에서만 나갑니다. 넘는 주문은 제안으로 남습니다.</Text>
          {!(Number(data.navKrw) > 0) && (
            <Text style={s.note}>증권사 순자산 미확인 · 종목 비중이나 하루 손실 한도를 설정하면 순자산 확인 전까지 자율 매수를 보류합니다.</Text>
          )}
          {editing ? (
            <>
              <View style={s.row}>
                {["KR", "US"].map((code) => (
                  <Button key={code} secondary selected={markets.includes(code)}
                    onPress={() => setMarkets((old) => (old.includes(code) ? old.filter((x) => x !== code) : [...old, code]))}>
                    {(markets.includes(code) ? "☑ " : "☐ ") + marketNames[code]}
                  </Button>
                ))}
              </View>
              <View style={s.grid}>
                {field("krOrderMax", "국내 1건 최대 (원)")}
                {field("krDailyBuyMax", "국내 하루 매수 최대 (원)")}
                {field("usOrderMax", "미국 1건 최대 (USD)")}
                {field("usDailyBuyMax", "미국 하루 매수 최대 (USD)")}
                {field("maxWeightPct", "종목당 최대 비중 (%)")}
                {field("dailyLossPct", "하루 손실 한도 (%)")}
              </View>
              {live && <Secret value={secret} onChange={setSecret} />}
              <View style={s.row}>
                <Button disabled={busy || (live && !secret)} onPress={() => saveMandate()}>한도 저장</Button>
                <Button secondary disabled={busy} onPress={() => setEditing(null)}>취소</Button>
              </View>
            </>
          ) : (
            <>
              <Line left="위임 시장" right={m.markets.map((x) => marketNames[x] ?? x).join(" · ") || "없음"} />
              <Line left="1건 최대" sub="국내 · 미국" right={limitText(m.orderMax.KR, "원") + " · " + limitText(m.orderMax.US, " USD")} />
              <Line left="하루 매수 최대" sub="국내 · 미국" right={limitText(m.dailyBuyMax.KR, "원") + " · " + limitText(m.dailyBuyMax.US, " USD")} />
              <Line left="종목당 최대 비중" sub="매수 후 순자산 대비" right={limitText(m.maxWeightPct, "%")} />
              <Line left="하루 손실 한도" sub="도달하면 그날 자율 매수 중지" right={m.dailyLossPct == null ? "제한 없음" : "-" + m.dailyLossPct + "%"} />
              {owner && <Button secondary onPress={() => startEdit(m)}>한도 수정</Button>}
            </>
          )}
        </Box>
      )}
      {live && data.liveEnabled && owner && (
        <Box title="실전 자율 운용">
          <Line left="상태" right={data.autonomousLive ? "켜짐 · 건별 승인 없음" : "꺼짐 · 자율 주문도 건별 승인"} />
          {autoLive ? (
            <>
              <Text style={s.note}>
                {data.autonomousLive
                  ? "끄면 실전 자율 주문은 다시 건별 비밀번호 승인을 받아야 나갑니다."
                  : "켜면 장전 AI와 채택 전략의 실전 자율 주문이 위임 한도 안에서 건별 승인 없이 전송될 수 있습니다. 한도를 넘는 주문은 제안으로 남습니다."}
              </Text>
              <Secret value={secret} onChange={setSecret} />
              <View style={s.row}>
                <Button disabled={busy || !secret} onPress={() => void send("/api/autonomous-live", { enabled: !data.autonomousLive, password: secret },
                  data.autonomousLive ? "실전 자율 운용을 껐습니다." : "실전 자율 운용을 켰습니다.")}>
                  {data.autonomousLive ? "끄기 확인" : "켜기 확인"}
                </Button>
                <Button secondary disabled={busy} onPress={() => setAutoLive(false)}>취소</Button>
              </View>
            </>
          ) : (
            <Button secondary onPress={() => { setSecret(""); setAutoLive(true); }}>
              {data.autonomousLive ? "실전 자율 운용 끄기" : "실전 자율 운용 켜기"}
            </Button>
          )}
        </Box>
      )}
      {proposals.length > 0 && (
        <Box title="자율 주문 제안">
          <Text style={s.note}>전략 알림이나 예산·위임 한도로 대기 중인 제안입니다. 확인하면 지시 주문이 되어 자율 주문 일시중지 중에도 정규장에 검사 후 전송될 수 있습니다.</Text>
          {proposals.map((c: Candidate) => (
            <View key={c.id} style={s.card}>
              <Line left={c.name + " " + (c.side === "buy" ? "매수" : "매도") + " " + c.quantity + "주"}
                sub={c.proposal!.reason} right={c.tradingDate} />
              <Text style={s.note}>{proposalTerms(c)}</Text>
              {owner && (reviewing === c.id ? (
                <>
                  {live && <Secret value={secret} onChange={setSecret} label="실전 주문 · 오너 비밀번호" />}
                  <View style={s.row}>
                    <Button disabled={busy || (live && !secret)} onPress={() => void send("/api/proposals",
                      { candidateId: c.id, expectedVersion: reviewVersion, decision: "accept", ...(live ? { password: secret } : {}) }, c.name + " 제안을 확인했습니다.")}>
                      제안 확인 · 주문
                    </Button>
                    <Button secondary disabled={busy} onPress={() => void send("/api/proposals", { candidateId: c.id, decision: "dismiss" }, c.name + " 제안을 거절했습니다.")}>
                      제안 거절
                    </Button>
                    <Button secondary disabled={busy} onPress={() => setReviewing("")}>닫기</Button>
                  </View>
                </>
              ) : (
                <Button secondary onPress={() => { setSecret(""); setReviewVersion(data.settingsVersion); setReviewing(c.id); }}>검토</Button>
              ))}
            </View>
          ))}
        </Box>
      )}
    </>
  );
}

const s = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.border },
  flex: { flex: 1, minWidth: 0 },
  left: { color: theme.text, fontWeight: "600" },
  sub: { color: theme.muted, fontSize: 12 },
  right: { color: theme.text },
  note: { color: theme.muted, lineHeight: 19 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  field: { width: 220, gap: 4 },
  input: { color: theme.text, backgroundColor: theme.field, borderWidth: 1, borderColor: theme.fieldBorder, borderRadius: 5, paddingHorizontal: 10, paddingVertical: 7 },
  card: { borderWidth: 1, borderColor: theme.border, borderRadius: 6, padding: 10, gap: 6 },
});
