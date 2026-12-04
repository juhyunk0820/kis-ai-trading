import React, {useMemo, useState} from "react";
import {Image, StyleSheet, Text, View} from "react-native";
import {fromByteArray} from "base64-js";
import {groupView} from "../../web/allocation";
import type {AssetGroup, Snapshot} from "./connection";
import {Button} from "./controls";
import {theme} from "./theme";

function Donut({svg,cashWeight,size}:{svg:string;cashWeight:string;size:number}) {
  const source=useMemo(()=>({uri:"data:image/svg+xml;base64,"+
    fromByteArray(Uint8Array.from(svg,char=>char.charCodeAt(0))),width:size,height:size,scale:1}),[svg,size]);
  return <View accessible accessibilityRole="image" accessibilityLabel={"예수금 비중 "+cashWeight}
    style={[styles.ring,{width:size,height:size}]}>
    <Image accessible={false} resizeMode="contain" source={source} style={{width:size,height:size}}/>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill,styles.center]}>
      <Text style={[styles.meta,styles.centerLabel]}>예수금</Text><Text style={[styles.ratio,styles.centerLabel]}>{cashWeight}</Text>
    </View>
  </View>;
}

function CurrencyGroup({group,compact}:{group:AssetGroup;compact:boolean}) {
  const [wide,setWide]=useState(false);
  const view=groupView(group,compact,theme.panel);
  const stocks=group.items.filter(item=>item.kind==="stock").length;
  return <View style={styles.group} onLayout={e=>setWide(e.nativeEvent.layout.width>=475)}>
    <View style={styles.summary}>
      <View style={styles.name}><Text accessibilityRole="header" style={styles.title}>{group.label}</Text>
        <Text style={styles.meta}>{compact && stocks>5?"평가액 상위 5종목 · 전체 "+stocks+"종목":"보유 "+stocks+"종목"}</Text></View>
      <View style={styles.total}><Text style={styles.meta}>합계</Text><Text style={styles.amount}>{view.total}</Text></View>
    </View>
    {!!view.status && <Text style={styles.meta}>{view.status}</Text>}
    <View style={[styles.values,wide && styles.horizontal]}>
      {view.svg && <Donut svg={view.svg} cashWeight={view.cashWeight} size={wide?128:108}/>}
      {view.rows.length>0 && <View style={[styles.table,wide && styles.expanded]}>
        <View style={styles.row}><Text style={[styles.name,styles.meta]}>자산 · 수량</Text><Text style={[styles.value,styles.meta]}>평가액</Text>
          <Text style={[styles.weight,styles.meta]}>비중</Text></View>
        {view.rows.map(row=><View key={row.id} accessible accessibilityLabel={[row.label,row.detail,row.value,"비중 "+row.weight].filter(Boolean).join(", ")} style={styles.row}>
          <View style={[styles.name,styles.key]}><View style={[styles.swatch,{backgroundColor:row.color}]}/>
            <View style={styles.name}><Text style={styles.stock}>{row.label}</Text>{!!row.detail && <Text style={styles.meta}>{row.detail}</Text>}</View></View>
          <Text style={[styles.value,styles.text]}>{row.value}</Text><Text style={[styles.weight,styles.meta]}>{row.weight}</Text>
        </View>)}
      </View>}
    </View>
  </View>;
}

export function AssetAllocation({data,compact=false}:{data:Snapshot;compact?:boolean}) {
  const [currency,setCurrency]=useState("KRW");
  const allocation=data.assetAllocation;
  if(!allocation)return <View style={styles.section}><Text style={styles.meta}>자산 비중 자료를 기다리고 있습니다.</Text>
    {data.holdings.slice(0,compact?5:undefined).map(h=><Text key={h.market+h.symbol} style={styles.text}>
      {h.name} · {h.symbol} · {h.quantity}주</Text>)}</View>;
  const groups=allocation.groups;
  const switchCurrency=compact && groups.length>1;
  const active=groups.find(g=>g.currency===currency) || groups[0];
  return <View style={styles.section}>
    {switchCurrency && <View style={styles.choices}>{groups.map(g=>
      <Button key={g.currency} secondary={g!==active} selected={g===active} onPress={()=>setCurrency(g.currency)}>{g.currency}</Button>)}</View>}
    {(switchCurrency?[active]:groups).map(g=><CurrencyGroup key={g.currency} group={g} compact={compact}/>)}
    {!!allocation.notice && <Text style={styles.meta}>{allocation.notice}</Text>}
  </View>;
}

const styles=StyleSheet.create({
  section:{gap:12,minWidth:0},choices:{flexDirection:"row",gap:5},group:{gap:8,minWidth:0},
  summary:{flexDirection:"row",alignItems:"flex-start",gap:12,justifyContent:"space-between"},
  title:{fontSize:15,fontWeight:"600",color:theme.text},meta:{fontSize:12,lineHeight:17,color:theme.muted},
  total:{alignItems:"flex-end",flexShrink:1},amount:{fontSize:19,fontWeight:"600",color:theme.text,fontVariant:["tabular-nums"]},
  values:{gap:5,minWidth:0},horizontal:{flexDirection:"row",alignItems:"center",gap:18},
  ring:{alignSelf:"center"},center:{justifyContent:"center"},centerLabel:{width:"100%",textAlign:"center"},
  ratio:{fontSize:19,fontWeight:"600",color:theme.text},
  table:{minWidth:0},expanded:{flex:1},row:{flexDirection:"row",alignItems:"center",gap:6,paddingVertical:7,borderBottomWidth:1,borderBottomColor:theme.border},
  name:{flex:1,minWidth:0},key:{flexDirection:"row",alignItems:"flex-start",gap:7},swatch:{width:8,height:8,borderRadius:4,marginTop:6},
  stock:{fontSize:13,lineHeight:18,fontWeight:"600",color:theme.text},text:{fontSize:13,color:theme.text},
  value:{flex:0.8,textAlign:"right",fontVariant:["tabular-nums"]},weight:{minWidth:50,maxWidth:73,textAlign:"right",fontVariant:["tabular-nums"]},
});
