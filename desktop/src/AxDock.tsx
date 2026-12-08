// 오른쪽 아래 AX 패널 (Windows). 어느 화면에서든 총괄 AI와 대화하고, 앱의 알림(이벤트 기록)을 본다. 웹 web/dock.js와 같은 동작.
import React, { useCallback, useEffect, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { fromByteArray } from "base64-js";
import { request, type Session } from "./connection";
import { Button } from "./controls";
import { ChatView } from "./ChatView";
import { theme } from "./theme";

export type AppEvent = {
  id: string; at: string; kind: string; severity: "info" | "notice" | "warning" | "critical";
  market: string | null; subject: string | null; title: string; body: string;
};
const severityName = { info: "알림", notice: "확인", warning: "주의", critical: "긴급" } as const;
const severityColor = { info: "#4f6d8f", notice: theme.mint, warning: theme.focus, critical: theme.up } as const;
const stamp = (v: string) => new Date(v).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false }) + " KST";
// AX 캐릭터: 웹 web/index.html #axFab과 같은 그림.
const icon = (() => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="3 1 42 45"><path d="M24 10V5.5" stroke="#9fd9cb" stroke-width="2" stroke-linecap="round"/><circle cx="24" cy="4.6" r="2.6" fill="#f3c977"/><rect x="5.5" y="19" width="5" height="9" rx="2.5" fill="#77e5cc"/><rect x="37.5" y="19" width="5" height="9" rx="2.5" fill="#77e5cc"/><path d="M16 45c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5z" fill="#77e5cc"/><path d="M20.2 43.2l2.6-2.4 2.1 1.4 3-3" fill="none" stroke="#0f1b2d" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="9" y="10" width="30" height="27" rx="12" fill="#e4f7f1"/><rect x="12.5" y="15" width="23" height="14" rx="7" fill="#0f1b2d"/><g class="ax-eyes" fill="#77e5cc"><ellipse cx="19.5" cy="21.2" rx="2.3" ry="2.9"/><ellipse cx="28.5" cy="21.2" rx="2.3" ry="2.9"/></g><path d="M21.2 25.3q2.8 2 5.6 0" fill="none" stroke="#77e5cc" stroke-width="1.5" stroke-linecap="round"/><circle cx="14.6" cy="32.2" r="1.7" fill="#f2a3ad" opacity=".8"/><circle cx="33.4" cy="32.2" r="1.7" fill="#f2a3ad" opacity=".8"/></svg>`;
  return { uri: "data:image/svg+xml;base64," + fromByteArray(Uint8Array.from(svg, (c) => c.charCodeAt(0))), width: 44, height: 44 };
})();

export type AiRole = {
  id: string; label: string; does: string; when: string; model: string | null; modelOverride: string | null; state: string | null;
  last: { at: string; ok: boolean; ms: number; error: string | null } | null;
  today: { calls: number; errors: number; inputTokens: number; outputTokens: number };
};
type RoleStatus = { defaultModel: string | null; simulated: boolean; ready: boolean; roles: AiRole[] };
const num = (n: number) => Number(n || 0).toLocaleString("ko-KR");

/** 담당 AI 탭: 역할별 모델, 지금 상태, 마지막 호출, 오늘 호출. 오너는 역할마다 모델을 바꿀 수 있다. 웹 dock.js drawRoles와 같은 내용. */
function RolesTab({ session, owner }: { session: Session; owner: boolean }) {
  const [status, setStatus] = useState<RoleStatus | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const load = useCallback(async (payload?: { role: string; model: string | null }) => {
    if (!owner) return;
    try {
      const next = await request<RoleStatus>(session.base, "/api/ai-roles", session.token, payload);
      setStatus(next); setError("");
      setDrafts(Object.fromEntries(next.roles.map((r) => [r.id, r.modelOverride ?? ""])));
    } catch (e) { setError(e instanceof Error ? e.message : "담당 AI를 불러오지 못했습니다."); }
  }, [owner, session]);
  useEffect(() => { void load(); }, [load]);
  const save = async (role: string, model: string | null) => { setBusy(role); await load({ role, model }); setBusy(""); };
  if (!owner) return <Text style={s.meta}>담당 AI는 오너 로그인에서 볼 수 있습니다.</Text>;
  return <ScrollView style={s.grow} contentContainerStyle={s.list}>
    {!!error && <Text style={s.error}>{error}</Text>}
    {!status && !error && <Text style={s.meta}>담당 AI를 불러오는 중입니다…</Text>}
    {status && !status.ready && <Text style={s.meta}>OpenAI 키를 등록하면 담당 AI가 일을 시작합니다.</Text>}
    {status?.roles.map((r) => {
      const last = r.last;
      const lastText = last ? stamp(last.at) + " · " + (last.ok ? "성공" : "실패") + " · " + (last.ms / 1000).toFixed(1) + "초" + (last.ok ? "" : " · " + (last.error ?? "")) : "아직 호출 없음";
      return <View key={r.id} style={[s.event, { borderLeftColor: !last ? "#4f6d8f" : last.ok ? theme.mint : theme.up }]}>
        <View style={s.roleHead}><Text style={s.title}>{r.label}</Text>{!!r.state && <Text style={s.state}>{r.state}</Text>}</View>
        <Text style={s.does}>{r.does}</Text>
        <Text style={s.meta}>언제 · {r.when}</Text>
        <Text style={s.meta}>모델 · {r.model ?? (status.simulated ? "합성 계좌 · AI 호출 없음" : "키 등록 대기")}{r.modelOverride ? "" : " (기본)"}</Text>
        <Text selectable style={s.meta}>마지막 · {lastText}</Text>
        <Text style={s.meta}>오늘 · 호출 {num(r.today.calls)}회{r.today.errors ? " · 실패 " + num(r.today.errors) + "회" : ""} · 토큰 {num(r.today.inputTokens + r.today.outputTokens)}</Text>
        {r.id !== "other" && <View style={s.roleModel}>
          <TextInput accessibilityLabel={r.label + " 모델"} placeholder={status.defaultModel ?? "기본 모델"} placeholderTextColor={theme.muted}
            value={drafts[r.id] ?? ""} onChangeText={(v) => setDrafts({ ...drafts, [r.id]: v })} autoCapitalize="none" autoCorrect={false}
            maxLength={64} style={s.input} />
          <Button disabled={!!busy} onPress={() => void save(r.id, (drafts[r.id] ?? "").trim() || null)}>모델 저장</Button>
          {!!r.modelOverride && <Button secondary disabled={!!busy} onPress={() => void save(r.id, null)}>기본으로</Button>}
        </View>}
      </View>;
    })}
  </ScrollView>;
}

/** Which page an event's subject opens. Kept in step with the web panel. */
export function subjectPage(subject: string | null): string | null {
  const kind = String(subject ?? "").split(":")[0];
  return ({ order: "거래 일지", candidate: "시장·후보", report: "AX·보고서", signal: "시그널", strategy: "전략 보관함",
    settings: "운영·계좌", mandate: "운영·계좌" } as Record<string, string>)[kind] ?? null;
}

export function AxDock({ session, owner, hidden, context, onNavigate, onOpenReport }: {
  session: Session; owner: boolean; hidden: boolean;
  context: () => Record<string, string>; onNavigate: (page: string) => void; onOpenReport: (id: string) => void;
}) {
  const [open, setOpen] = useState(false), [tab, setTab] = useState<"chat" | "alerts" | "roles">("chat");
  const [events, setEvents] = useState<AppEvent[]>([]), [error, setError] = useState(""), [seen, setSeen] = useState(0);
  const { width, height } = useWindowDimensions();
  const poll = useCallback(async () => {
    if (!owner) return;
    try {
      setEvents((await request<{ events: AppEvent[] }>(session.base, "/api/events?limit=50", session.token)).events);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "알림을 불러오지 못했습니다."); }
  }, [owner, session]);
  useEffect(() => {
    void poll();
    const timer = setInterval(() => void poll(), 20000);
    return () => clearInterval(timer);
  }, [poll]);
  const top = Number(events[0]?.id ?? 0);
  useEffect(() => { if (open && tab === "alerts" && top > seen) setSeen(top); }, [open, tab, top, seen]);
  const unseen = events.filter((e) => e.severity !== "info" && Number(e.id) > seen).length;
  if (hidden) return null;
  const where = context();
  const panelWidth = Math.min(410, width - 36), panelHeight = Math.min(640, height - 120);
  return <>
    {open && <View style={[s.panel, { width: panelWidth, height: panelHeight }]} accessibilityLabel="AX 총괄 AI">
      <View style={s.head}>
        <Text style={s.brand}>AX</Text>
        <Button secondary={tab !== "chat"} onPress={() => setTab("chat")}>대화</Button>
        <Button secondary={tab !== "alerts"} onPress={() => { setTab("alerts"); void poll(); }}>알림</Button>
        <Button secondary={tab !== "roles"} onPress={() => setTab("roles")}>담당 AI</Button>
        <View style={s.grow} />
        <Button secondary onPress={() => { setOpen(false); onNavigate("AX·보고서"); }}>전체</Button>
        <Button secondary onPress={() => setOpen(false)}>닫기</Button>
      </View>
      <Text style={s.context} numberOfLines={1}>지금 화면 · {where.title}{where.symbol ? " · " + (where.name || where.symbol) : ""}</Text>
      {tab === "chat" ? <View style={s.grow}>
        <ChatView compact session={session} owner={owner} context={context} onOpenReport={(id) => { setOpen(false); onOpenReport(id); }} />
      </View> : tab === "roles" ? <RolesTab session={session} owner={owner} /> : <ScrollView style={s.grow} contentContainerStyle={s.list}>
        {!owner && <Text style={s.meta}>알림은 오너 로그인에서 볼 수 있습니다.</Text>}
        {!!error && <Text style={s.error}>{error}</Text>}
        {owner && !events.length && !error && <Text style={s.meta}>아직 기록된 알림이 없습니다. 주문 접수·체결, 한도 초과 제안, 정지, 시그널, 보고서 발행이 여기에 쌓입니다.</Text>}
        {events.map((e) => {
          const page = subjectPage(e.subject);
          return <View key={e.id} style={[s.event, { borderLeftColor: severityColor[e.severity] }]}>
            <Text style={s.meta}><Text style={{ color: severityColor[e.severity] }}>{severityName[e.severity]}</Text> · {stamp(e.at)}{e.market ? " · " + e.market : ""}</Text>
            <Text selectable style={s.title}>{e.title}</Text>
            {!!e.body && <Text selectable style={s.meta}>{e.body}</Text>}
            {page && <View style={s.links}><Button secondary onPress={() => {
              if (page === "AX·보고서" && e.subject) { setOpen(false); onOpenReport(e.subject.slice("report:".length)); }
              else onNavigate(page);
            }}>{page + " 열기"}</Button></View>}
          </View>;
        })}
      </ScrollView>}
    </View>}
    <Pressable accessibilityRole="button" accessibilityLabel={"AX " + (open ? "닫기" : "열기") + (unseen ? " · 확인할 알림 " + unseen + "건" : "")}
      accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
      style={({ pressed }) => [s.fab, open && s.fabOpen, pressed && s.fabPressed]}>
      <Image accessible={false} source={icon} style={s.icon} />
      {unseen > 0 && <View style={s.badge}><Text style={s.badgeText}>{unseen > 9 ? "9+" : unseen}</Text></View>}
    </Pressable>
  </>;
}

const s = StyleSheet.create({
  fab: { position: "absolute", right: 22, bottom: 22, width: 58, height: 58, borderRadius: 29, alignItems: "center", justifyContent: "center",
    backgroundColor: "#1d3a5c", borderWidth: 1, borderColor: "#3f6a95" },
  fabOpen: { backgroundColor: "#24476e", borderColor: theme.mint }, fabPressed: { backgroundColor: "#2a5582" },
  icon: { width: 44, height: 44 },
  badge: { position: "absolute", top: -3, right: -3, minWidth: 21, height: 21, borderRadius: 11, paddingHorizontal: 5,
    backgroundColor: theme.up, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: theme.background },
  badgeText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  panel: { position: "absolute", right: 18, bottom: 92, padding: 12, gap: 6, backgroundColor: theme.nav, borderWidth: 1,
    borderColor: theme.border, borderRadius: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  brand: { color: theme.text, fontSize: 16, fontWeight: "700", marginRight: 2 },
  grow: { flex: 1, minHeight: 0 },
  context: { color: theme.muted, fontSize: 12 },
  list: { gap: 8 },
  event: { backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.border, borderLeftWidth: 3, borderRadius: 8, padding: 9, gap: 3 },
  title: { color: theme.text, fontWeight: "600" }, meta: { color: theme.muted, fontSize: 12, lineHeight: 17 },
  error: { color: theme.danger }, links: { flexDirection: "row", marginTop: 4 },
  roleHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  state: { color: theme.mint, fontSize: 12 }, does: { color: theme.text, fontSize: 13, marginVertical: 2 },
  roleModel: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  input: { flex: 1, minWidth: 0, color: theme.text, backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border,
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, fontSize: 13 },
});
