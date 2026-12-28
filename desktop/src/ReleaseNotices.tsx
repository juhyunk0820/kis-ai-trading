import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import installed from "../../web/releases.json";
import { Button } from "./controls";
import { checkUpdate, startUpdate, updateStatus } from "./desktop-update";
import { manualUpdateUrl, needsManualUpdate, updateFailure, watchUpdate } from "./update-monitor";
import { compareVersions, releaseHistory, releaseKind, type ReleaseInfo } from "./release-info";
import { theme } from "./theme";

type Upgrade = { version: string; commit: string };
type Phase = "checking" | "ready" | "failed" | "installing";

/** Only an independently checked Windows release can become an installer target. */
export function useDesktopUpdate() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [offer, setOffer] = useState<Upgrade | null>(null);
  const [message, setMessage] = useState("");
  const [showRecovery, setShowRecovery] = useState(false);
  const busy = useRef(false);
  const checked = useRef(0);

  const check = useCallback(async (manual = false) => {
    if (busy.current || (!manual && Date.now() - checked.current < 60_000)) return;
    busy.current = true;
    setShowRecovery(false);
    if (updateStatus() === null) {
      setMessage("진행 중인 업데이트에 다시 연결했습니다. 앱을 열어 두세요.");
      setPhase("installing");
      return;
    }
    checked.current = Date.now();
    setPhase("checking");
    try {
      const latest = await checkUpdate();
      setOffer(latest && compareVersions(latest.version, installed.version) > 0 ? latest : null);
      setPhase("ready");
    } catch {
      setOffer(null);
      setMessage("Windows 앱의 새 버전을 확인하지 못했습니다. 연결을 확인하고 다시 시도하세요.");
      setPhase("failed");
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => {
    void check();
    const timer = setInterval(() => void check(), 4 * 60 * 60_000);
    return () => clearInterval(timer);
  }, [check]);

  // Launching the helper is not proof of installation. A successful replacement restarts this app.
  async function install() {
    if (busy.current || phase !== "ready" || !offer) return;
    busy.current = true;
    setMessage("파일을 확인 중입니다. 앱을 열어 두세요. 확인이 끝나면 앱이 닫히고 다시 열립니다.");
    try {
      await startUpdate(offer);
      setPhase("installing");
    } catch {
      busy.current = false;
      setMessage(updateFailure(18));
      setShowRecovery(true);
      setPhase("failed");
    }
  }
  useEffect(() => {
    if (phase !== "installing") return;
    return watchUpdate(updateStatus,
      () => setMessage("업데이트 도구가 계속 실행 중입니다. 앱을 열어 두세요."),
      code => {
        busy.current = false;
        setMessage(updateFailure(code));
        setShowRecovery(needsManualUpdate(code));
        setPhase("failed");
      });
  }, [phase]);
  return { phase, offer, check, message, install, showRecovery };
}

export function ReleaseButton({ active, available, open }: {
  active: boolean; available: boolean; open: () => void;
}) {
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }}
    accessibilityLabel={`공지사항, 설치된 버전 ${installed.version}${available ? ", 업데이트 가능" : ""}`}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={open} onAccessibilityTap={open}
    style={({pressed}) => [s.footer, (pressed || active) && s.active, focused && s.focus]}>
    <Text style={s.footerLabel}>공지사항</Text>
    <Text style={s.footerVersion}>v{installed.version}</Text>
    {available && <Text style={s.available}>업데이트 가능</Text>}
  </Pressable>;
}

function ManualUpdate() {
  const [failed, setFailed] = useState(false);
  return <View style={s.recovery}>
    <View style={s.actions}>
      <Button secondary onPress={() => {
        void Linking.openURL(manualUpdateUrl).catch(() => setFailed(true));
      }}>공식 최신 ZIP 다운로드</Button>
    </View>
    <Text style={s.meta}>직접 설치할 때는 기존 폴더를 보존하고 새 빈 폴더에 ZIP을 풀어 TradingDesk.exe를 실행하세요.</Text>
    {failed && <Text selectable accessibilityLiveRegion="polite" style={s.body}>브라우저에서 다음 주소를 열어 주세요.{"\n"}{manualUpdateUrl}</Text>}
  </View>;
}

export function ReleaseNotices({ server, update, busy }: {
  server?: ReleaseInfo; update: ReturnType<typeof useDesktopUpdate>; busy: boolean;
}) {
  const { phase, offer, message, install, check } = update;
  const [confirmed, setConfirmed] = useState<Upgrade | null>(null);
  const { serverVersion, notices } = releaseHistory(installed, server);
  const confirming = phase === "ready" && offer && confirmed === offer;
  return <View style={s.page}>
    <View style={s.summary}>
      <View style={s.row}>
        <Text style={s.version}>Windows 앱 v{installed.version}</Text>
        <Text style={s.meta}>서버 {serverVersion ? "v" + serverVersion : "버전 미확인"}</Text>
      </View>
      <Text accessibilityLiveRegion="polite" style={[s.body, phase === "failed" && s.error]}>
        {phase === "installing" ? message
          : phase === "checking" ? "Windows 앱의 새 버전을 확인하고 있습니다."
          : phase === "failed" ? message
          : offer ? `Windows 앱 v${offer.version}을 설치할 수 있습니다.`
          : "Windows 앱이 최신 버전입니다."}
      </Text>
      {confirming ? <>
        <Text style={s.body}>현재 버전을 백업한 뒤 같은 폴더에 새 파일을 설치하고 앱을 다시 시작합니다. 저장하지 않은 작업은 사라질 수 있습니다.</Text>
        <View style={s.actions}>
          <Button onPress={() => { setConfirmed(null); void install(); }} disabled={busy}>설치 후 다시 시작</Button>
          <Button secondary onPress={() => setConfirmed(null)}>취소</Button>
        </View>
      </> : phase !== "installing" ? <View style={s.actions}>
        {phase === "ready" && offer && <Button onPress={() => setConfirmed(offer)}>앱 업데이트</Button>}
        <Button secondary onPress={() => void check(true)} disabled={phase === "checking"}>
          {phase === "failed" ? "다시 확인" : "업데이트 확인"}
        </Button>
      </View> : null}
      {phase === "failed" && update.showRecovery && <ManualUpdate />}
    </View>
    {notices.map(n => <View key={n.version} style={s.release}>
      <View style={s.row}>
        <Text selectable style={s.version}>v{n.version}</Text>
        <Text style={s.meta}>{n.tags?.join(" · ") || releaseKind(n.version)}</Text>
        {n.version === installed.version && <Text style={s.installed}>설치됨</Text>}
        <Text style={[s.meta, s.date]}>{n.date}</Text>
      </View>
      <Text accessibilityRole="header" selectable style={s.title}>{n.title}</Text>
      {n.summary ? <Text selectable style={s.body}>{n.summary}</Text> : null}
      {n.changes.map((line, i) => <View key={i} style={s.change}>
        <Text style={s.bullet}>{n.changeTags?.[i] ? "["+n.changeTags[i]+"]" : "•"}</Text><Text selectable style={[s.body, s.copy]}>{line}</Text>
      </View>)}
    </View>)}
  </View>;
}

const s = StyleSheet.create({
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap",
    borderWidth: 1, borderColor: "transparent", borderRadius: 5, paddingVertical: 7, paddingHorizontal: 5, gap: 5 },
  active: { backgroundColor: theme.selected },
  focus: { borderColor: theme.focus },
  footerLabel: { color: theme.text, fontSize: 13, fontWeight: "600", minWidth: 58 },
  footerVersion: { color: theme.mint, fontSize: 13, fontWeight: "600", minWidth: 48 },
  available: { color: theme.focus, fontSize: 12 },
  page: { maxWidth: 900, width: "100%", alignSelf: "flex-start" },
  summary: { padding: 16, gap: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.panel },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 12, rowGap: 5 },
  version: { color: theme.text, fontSize: 18, fontWeight: "700" },
  meta: { color: theme.muted, fontSize: 14 },
  installed: { color: theme.mint, fontSize: 14, fontWeight: "600" },
  date: { marginLeft: "auto" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  recovery: { borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 12, gap: 8 },
  release: { paddingVertical: 22, borderBottomWidth: 1, borderBottomColor: theme.border, gap: 6 },
  title: { marginVertical: 3, color: theme.text, fontSize: 17, fontWeight: "600" },
  body: { color: theme.text, fontSize: 15, lineHeight: 23 },
  change: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  bullet: { fontSize: 16, lineHeight: 23, color: theme.mint },
  copy: { flex: 1 },
  error: { color: theme.danger },
});
