import { theme } from "./theme";
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { HttpError, request, type Session } from "./connection";

// 시장 개관, matching web/overview.js: breadth, heatmap, index contribution, sector ranking and new highs.
type Stock = { symbol: string; name: string; exchange: string; changePct: number; weight: number; sector: string | null };
type Listed = Stock & { close: number; surge: number | null };
type Side = { members: number; total: number; up: (Stock & { points: number })[]; down: (Stock & { points: number })[] };
export type Overview = {
  market: "KR" | "US"; day: string | null; source: string;
  coverage: { measured: number; total: number };
  breadth: { up: number; down: number; flat: number };
  heatmap: Stock[];
  contribution: Record<"KOSPI" | "KOSDAQ", Side> | null;
  sectors: {
    code: string; exchange: string; name: string; count: number; change1dPct: number | null; change5dPct?: number | null; change20dPct: number | null; leader: string;
    upShare?: number; flow?: "rising" | "fading" | "steady" | null; held?: string[]; signals?: { buy: number; sell: number };
  }[];
  highs: { window: number; high: Listed[]; low: Listed[]; surge: Listed[] };
};

export type Temperature = {
  market: "KR" | "US"; day: string | null; score: number | null; label: string | null; index: string; note: string;
  change: { d1: number | null; d5: number | null };
  components: { key: string; label: string; value: number | null; unit: string; pct: number | null; text: string }[];
  history: { day: string; score: number }[];
};
const sign = (v: number | null | undefined, d = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(d));
const tone = (v: number | null | undefined) => (v == null || v === 0 ? theme.muted : v > 0 ? theme.up : theme.down);
export function tileColor(change: number) {
  const a = (0.18 + Math.min(Math.abs(change) / 4, 1) * 0.62).toFixed(2);
  return change > 0 ? "rgba(242,97,109," + a + ")" : change < 0 ? "rgba(92,155,255," + a + ")" : "rgba(159,179,200,0.18)";
}

function Block({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <View style={s.block}><Text style={s.h4}>{title}{note ? <Text style={s.small}>  {note}</Text> : null}</Text>{children}</View>;
}
function Row({ name, value, color }: { name: string; value: string; color?: string }) {
  return <View style={s.row}><Text style={s.rowName} numberOfLines={1}>{name}</Text><Text style={[s.rowValue, color ? { color } : null]}>{value}</Text></View>;
}
function List({ title, items, value }: { title: string; items: Listed[]; value: (s: Listed) => [string, string?] }) {
  return <View style={s.col}><Text style={s.h5}>{title} <Text style={s.small}>{items.length}</Text></Text>
    {items.length ? items.slice(0, 6).map((x) => { const [v, c] = value(x); return <Row key={x.symbol} name={x.name} value={v} color={c} />; })
      : <Text style={s.small}>해당 종목 없음</Text>}</View>;
}

/** 시장 온도계: 0 공포 ~ 100 탐욕, matching web/overview.js. */
function TemperatureBlock({ t }: { t?: Temperature }) {
  if (!t) return null;
  if (t.score == null) return <Block title="시장 온도계"><Text style={s.small}>지난 1년 비교에 쓸 일봉이 아직 부족합니다(과거 일봉 채우는 중).</Text></Block>;
  const color = t.score < 40 ? theme.down : t.score < 60 ? theme.muted : theme.up;
  const ch = (v: number | null, n: string) => (v == null ? "" : n + " " + (v > 0 ? "+" : "") + v);
  return (
    <Block title="시장 온도계" note={t.day + " · " + t.index + " 기준 지수"}>
      <Text style={[s.tempScore, { color }]}>{t.score} <Text style={s.tempLabel}>{t.label}</Text></Text>
      <Text style={s.small}>{[ch(t.change.d1, "전일"), ch(t.change.d5, "5일 전")].filter(Boolean).join(" · ")}</Text>
      <View style={s.tempBar}>
        <View style={{ flex: 1, backgroundColor: theme.down }} /><View style={{ flex: 1, backgroundColor: "#3a4f6b" }} /><View style={{ flex: 1, backgroundColor: theme.up }} />
        <View style={[s.tempMark, { left: `${t.score}%` }]} />
      </View>
      {t.components.map((c) => (
        <View key={c.key} style={s.tempPart}>
          <View style={s.row}><Text style={s.rowName}>{c.label}</Text><Text style={s.rowValue}>{c.pct ?? "—"}</Text></View>
          <View style={s.tempPct}><View style={{ width: `${c.pct ?? 0}%`, height: "100%", backgroundColor: theme.mint }} /></View>
          <Text style={s.small}>{c.text}</Text>
        </View>
      ))}
      <Text style={s.small}>{t.note}</Text>
    </Block>
  );
}

export function MarketOverview({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [market, setMarket] = useState<"KR" | "US">("KR");
  const [data, setData] = useState<Partial<Record<"KR" | "US", Overview>>>({});
  const [temp, setTemp] = useState<Partial<Record<"KR" | "US", Temperature>>>({});
  const [error, setError] = useState("");
  const expiry = useRef(onExpired); expiry.current = onExpired;
  useEffect(() => {
    let active = true;
    const load = () => request<Overview>(session.base, "/api/market-overview/" + market, session.token)
      .then((o) => { if (active) { setData((d) => ({ ...d, [market]: o })); setError(""); } })
      .catch((e) => { if (!active) return; if (e instanceof HttpError && e.status === 401) expiry.current(); else setError(e instanceof Error ? e.message : "시장 개관 조회 실패"); });
    const loadTemp = () => request<Temperature>(session.base, "/api/market-temperature?market=" + market, session.token)
      .then((t) => { if (active) setTemp((d) => ({ ...d, [market]: t })); }).catch(() => {});
    void load(); void loadTemp();
    const timer = setInterval(() => { void load(); void loadTemp(); }, 5 * 60_000);
    return () => { active = false; clearInterval(timer); };
  }, [market, session.base, session.token]);

  const o = data[market];
  const head = (
    <View style={s.tabs}>
      <Button secondary={market !== "KR"} selected={market === "KR"} onPress={() => setMarket("KR")}>국내</Button>
      <Button secondary={market !== "US"} selected={market === "US"} onPress={() => setMarket("US")}>미국</Button>
    </View>
  );
  if (!o) return <Box title="시장 개관">{head}<Text style={s.small}>{error || "시장 개관 계산 중"}</Text></Box>;
  if (!o.day || !o.coverage.measured) return <Box title="시장 개관">{head}<Text style={s.small}>저장된 일봉이 아직 없습니다.</Text></Box>;
  const { up, down, flat } = o.breadth, total = up + down + flat || 1;
  const max = Math.sqrt(o.heatmap[0]?.weight ?? 1) || 1;
  return (
    <Box title={"시장 개관 · " + o.day}>
      {head}
      <Text style={s.small}>{o.source} · 측정 {o.coverage.measured}/{o.coverage.total}종목. 수집이 끝난 종목만 반영합니다.</Text>
      <TemperatureBlock t={temp[market]} />
      <Block title="시장 폭">
        <View style={s.breadth}>
          {up ? <View style={{ flex: up, backgroundColor: theme.up }} /> : null}
          {flat ? <View style={{ flex: flat, backgroundColor: theme.muted }} /> : null}
          {down ? <View style={{ flex: down, backgroundColor: theme.down }} /> : null}
        </View>
        <Text style={s.small}><Text style={{ color: theme.up }}>상승 {up}</Text> · 보합 {flat} · <Text style={{ color: theme.down }}>하락 {down}</Text> · 상승 비율 {Math.round((up / total) * 100)}%</Text>
      </Block>
      {o.heatmap.length ? <Block title="시장 한눈에 보기" note={(o.market === "KR" ? "시가총액" : "거래대금") + " 상위 " + o.heatmap.length + "종목"}>
        <View style={s.heatmap}>{o.heatmap.map((x) => {
          const grow = Math.max(1, Math.round((Math.sqrt(x.weight) / max) * 12));
          return <View key={x.symbol} accessibilityLabel={x.name + " " + sign(x.changePct) + "%"}
            style={[s.tile, { flexGrow: grow, flexBasis: Math.max(84, grow * 22), backgroundColor: tileColor(x.changePct) }]}>
            <Text style={s.tileName} numberOfLines={1}>{x.name}</Text><Text style={s.tileValue}>{sign(x.changePct)}%</Text>
          </View>;
        })}</View>
      </Block> : null}
      {o.contribution ? <Block title="지수를 움직인 종목" note="시가총액 가중 추정치">
        <View style={s.columns}>{(["KOSPI", "KOSDAQ"] as const).map((ex) => {
          const c = o.contribution![ex];
          return <View key={ex} style={s.col}>
            <Text style={s.h5}>{ex} {c?.members ? <Text style={{ color: tone(c.total) }}>{sign(c.total)}%</Text> : null}</Text>
            {!c?.members ? <Text style={s.small}>시가총액 자료 대기</Text> : <>
              {c.up.slice(0, 5).map((x) => <Row key={x.symbol} name={x.name} value={sign(x.points, 3) + "%p"} color={theme.up} />)}
              {c.down.slice(0, 5).map((x) => <Row key={x.symbol} name={x.name} value={sign(x.points, 3) + "%p"} color={theme.down} />)}
            </>}
          </View>;
        })}</View>
      </Block> : null}
      <Block title="업종 흐름" note={o.market === "KR" ? "시가총액 가중 · 1일 / 5일 / 20일 · 흐름은 최근 5일과 20일 평균 속도 비교" : undefined}>
        {o.market !== "KR" ? <Text style={s.small}>미국 업종 이름 자료는 아직 연결 전입니다.</Text>
          : !o.sectors.length ? <Text style={s.small}>업종 코드 수집 대기</Text>
          : o.sectors.slice(0, 15).map((g) => (
            <View key={g.exchange + g.code} style={[s.row, g.held?.length ? s.mineRow : null]}>
              <View style={s.sectorName}>
                <Text style={s.rowName} numberOfLines={1}>{g.name} <Text style={s.small}>{g.exchange} · {g.count} · {g.leader}</Text></Text>
                <Text style={s.small} numberOfLines={1}>
                  {[flowText[g.flow ?? ""] ?? null, g.upShare != null ? "상승 " + g.upShare + "%" : null,
                    g.signals && (g.signals.buy || g.signals.sell) ? "신호 매수 " + g.signals.buy + " · 매도 " + g.signals.sell : null,
                    g.held?.length ? "보유 " + g.held.join(", ") : null].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <Text style={[s.rowValue, { color: tone(g.change1dPct) }]}>{sign(g.change1dPct)}%</Text>
              <Text style={[s.rowValue, { color: tone(g.change5dPct ?? null) }]}>{sign(g.change5dPct ?? null)}%</Text>
              <Text style={[s.rowValue, { color: tone(g.change20dPct) }]}>{sign(g.change20dPct)}%</Text>
            </View>
          ))}
      </Block>
      <Block title="신고가·신저가·거래량 급증" note={"최근 " + o.highs.window + "거래일 기준"}>
        <View style={s.columns}>
          <List title="신고가" items={o.highs.high} value={(x) => [sign(x.changePct) + "%", tone(x.changePct)]} />
          <List title="신저가" items={o.highs.low} value={(x) => [sign(x.changePct) + "%", tone(x.changePct)]} />
          <List title="거래량 급증" items={o.highs.surge} value={(x) => ["평소의 " + x.surge + "배"]} />
        </View>
      </Block>
    </Box>
  );
}

const flowText: Record<string, string> = { rising: "강해지는 중", fading: "식는 중", steady: "보합 흐름" };
const s = StyleSheet.create({
  sectorName: { flex: 1, minWidth: 0 },
  mineRow: { borderLeftWidth: 3, borderLeftColor: theme.mint, paddingLeft: 6 },
  tempScore: { fontSize: 34, fontWeight: "700" },
  tempLabel: { fontSize: 15, color: theme.text },
  tempBar: { flexDirection: "row", height: 10, borderRadius: 5, overflow: "visible", marginVertical: 8, position: "relative" },
  tempMark: { position: "absolute", top: -4, width: 4, height: 18, marginLeft: -2, borderRadius: 2, backgroundColor: theme.text },
  tempPart: { gap: 2, marginTop: 4 },
  tempPct: { height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: theme.panel2 },
  tabs: { flexDirection: "row", gap: 6, marginBottom: 6 },
  block: { marginTop: 12, gap: 6 },
  h4: { color: theme.text, fontSize: 14, fontWeight: "700" },
  h5: { color: theme.text, fontSize: 13, fontWeight: "700", marginBottom: 2 },
  small: { color: theme.muted, fontSize: 12, fontWeight: "400" },
  breadth: { flexDirection: "row", height: 10, borderRadius: 5, overflow: "hidden", backgroundColor: theme.border },
  heatmap: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
  tile: { minHeight: 46, padding: 6, borderRadius: 4, justifyContent: "center" },
  tileName: { color: theme.text, fontSize: 12, fontWeight: "700" },
  tileValue: { color: theme.text, fontSize: 11 },
  columns: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  col: { flexGrow: 1, flexBasis: 200, gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 3, borderBottomWidth: 1, borderColor: theme.border },
  rowName: { flex: 1, color: theme.text, fontSize: 13 },
  rowValue: { color: theme.text, fontSize: 13, minWidth: 64, textAlign: "right" },
});
