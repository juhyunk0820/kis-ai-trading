import { theme } from "./theme";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box, Button } from "./controls";
import { shares } from "./strategy-form";

const powerStatus = {
  idle: "조회 대기", checking: "조회 중", ready: "조회 완료",
  partial: "일부 확인", unavailable: "조회 불가", stale: "이전 조회",
};
type UsBuyingPower = {
  day: string; status: keyof typeof powerStatus;
  cashKrw: number | null; cashUsd: number | null; exchangeRate: number | null; budgetUsd: number | null;
  checkedAt: string | null; total: number; checked: number; verified: number; buyable: number; blocked: number;
  selectedBuys: number; selectedSells: number; reviewed?: boolean; reason: string;
  items: {symbol: string; price: number; quantity: number | null; afterExchangeQuantity: number | null; checkedAt: string | null}[];
};
const amount = (n: number | null, unit: string) => n == null ? "미확인" : n.toLocaleString("ko-KR") + unit;
const checked = (at: string | null) => at ?
  new Date(at).toLocaleString("ko-KR", {timeZone: "Asia/Seoul", hour12: false}) + " KST" : "조회 전";
type CheckAction = {onCheck: () => void; busy: boolean};

function PowerPanel({p, action}: {p: UsBuyingPower; action: CheckAction}) {
  const [limit, setLimit] = React.useState(0);
  const checking = p.status === "checking";
  const stale = p.status === "stale";
  const totals = [
    ["원화 예수금", amount(p.cashKrw, "원")], ["달러 예수금", amount(p.cashUsd, " USD")],
    ["적용 환율", amount(p.exchangeRate, "원/USD")], ["매수 공통 예산", amount(p.budgetUsd, " USD")],
  ];
  return <View style={s.power}>
    <View style={s.head}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.heading}>미국 주식 구매력</Text>
        <Text style={[s.note, p.status === "idle" ? null : {color: checking || p.status === "ready" ? theme.mint : theme.focus}]}>
          {powerStatus[p.status]}{checking ? " " + p.checked + " / " + p.total : ""}
        </Text>
      </View>
      <Button secondary disabled={action.busy || checking} onPress={action.onCheck}>
        {checking ? "KIS 조회 중" : "미국 구매력 조회"}
      </Button>
    </View>
    <Text style={s.note}>거래일 {p.day} · {p.checkedAt ? "마지막 조회 " : ""}{checked(p.checkedAt)}</Text>
    <View style={s.amounts}>
      {totals.map(([label, value]) => <View key={label} style={s.amount}>
        <Text style={s.note}>{label}</Text><Text selectable style={s.heading}>{value}</Text>
      </View>)}
    </View>
    {p.total > 0 && <View style={s.head}>
      <Text style={s.metric}>{stale ? "이전 결과 · " : ""}KIS 확인 {p.verified} / {p.total}종목 · 1주 이상 매수 가능 {p.buyable}종목</Text>
      <Text style={s.metric}>{p.reviewed === false ? "장전 GPT 판단 대기" :
        "GPT 선정 매수 " + p.selectedBuys + " · 매도 " + p.selectedSells + " · 구매력으로 보류 " + p.blocked + "건"}</Text>
    </View>}
    {p.reason ? <Text style={s.metric}>{p.reason}</Text> : null}
    <Text style={s.note}>원화 자동환전을 이용하면 달러 예수금이 0이어도 매수할 수 있습니다. 종목별 수량은 같은 예산을 쓰므로 합산하지 않습니다. 조회만으로 환전이나 주문이 진행되지는 않습니다.</Text>
    {p.items.length > 0 && <Button secondary onPress={() => setLimit(limit ? 0 : 10)}>
      {limit ? "종목별 수량 접기" : "종목별 수량 보기 · " + p.items.length + "종목"}
    </Button>}
    {p.items.slice(0,limit).map(x => <View key={x.symbol} style={s.powerItem}>
      <View style={s.head}>
        <Text selectable style={s.metric}>{x.symbol} · 기준가 {amount(x.price, " USD")}</Text>
        <Text style={s.note}>{checked(x.checkedAt)}</Text>
      </View>
      <Text selectable style={s.metric}>KIS 매수 가능 {shares(x.quantity)} · 환전 후 참고 {shares(x.afterExchangeQuantity)}</Text>
    </View>)}
    {limit > 0 && limit < p.items.length && <Button secondary onPress={() => setLimit(limit + 10)}>
      {"더 보기 · " + limit + " / " + p.items.length + "종목"}
    </Button>}
  </View>;
}

export type AutomationView = {
  usBuyingPower?: UsBuyingPower | null;
  permission: string;
  heartbeat: string;
  markets: {
    market: "KR" | "US";
    day: string;
    phase: string;
    decision: string;
    candidates: number;
    accepted: number;
    buyShares: number;
    sellShares: number;
    schedule: string;
    details: string[];
  }[];
};

export function AutomationStatus({status, powerAction}:{status?: AutomationView; powerAction?: CheckAction}) {
  if (!status) return null;
  return <Box title="자동매매 진행">
    <View style={s.head}><Text style={s.heading}>{status.permission}</Text><Text style={s.note}>{status.heartbeat}</Text></View>
    <View style={s.markets}>{status.markets.map(m => <View key={m.market} style={s.card}>
      <View style={s.head}><Text style={[s.heading, s.marketName]}>{m.market === "KR" ? "국내" : "미국"}</Text>
        <Text style={s.note}>{m.day} · {m.phase}</Text></View>
      <Text style={s.decision}>{m.decision}</Text>
      <View style={s.head}><Text style={s.metric}>선정 후보 {m.candidates}종목</Text>
        <Text style={s.metric}>자동 주문 접수 {m.accepted}건</Text></View>
      <View style={s.head}><Text style={s.metric}>매수 체결 {m.buyShares}주</Text>
        <Text style={s.metric}>매도 체결 {m.sellShares}주</Text></View>
      {m.details.map(line => <Text key={line} style={s.note}>{line}</Text>)}
      <Text style={s.schedule}>{m.schedule}</Text>
    </View>)}</View>
    {powerAction && status.usBuyingPower && <PowerPanel key={status.usBuyingPower.day} p={status.usBuyingPower} action={powerAction} />}
  </Box>;
}
const s=StyleSheet.create({
  power:{gap:8,marginTop:6,paddingTop:12,borderTopWidth:1,borderColor:theme.border},
  amounts:{flexDirection:"row",flexWrap:"wrap",gap:9,padding:12,borderRadius:6,backgroundColor:theme.panel2},
  amount:{flexGrow:1,flexBasis:160,gap:3},
  powerItem:{borderTopWidth:1,borderColor:theme.border,paddingTop:6,gap:3},
  head:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",columnGap:12,rowGap:3},
  markets:{flexDirection:"row",flexWrap:"wrap",gap:9},
  card:{flexGrow:1,flexBasis:260,minWidth:0,padding:11,gap:6,borderWidth:1,borderColor:theme.border,borderRadius:6},
  heading:{color:theme.text,fontSize:16,fontWeight:"700"},
  // Windows measured the bold market name too narrow and cut "국내" to "국"; keep it from shrinking.
  marketName:{flexShrink:0,minWidth:40},
  decision:{color:theme.mint,fontSize:15,fontWeight:"700"},
  metric:{color:theme.text,fontSize:14},
  note:{color:theme.muted,fontSize:13},
  schedule:{color:theme.muted,fontSize:12,marginTop:2},
});
