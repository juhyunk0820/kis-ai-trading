import { theme } from "./theme";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Box } from "./controls";

export type AutomationView = {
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

export function AutomationStatus({status}:{status?: AutomationView}) {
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
  </Box>;
}
const s=StyleSheet.create({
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
