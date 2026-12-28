import React, {useState} from "react";
import {Pressable, StyleSheet, Text, View} from "react-native";
import type {Focus} from "../../web/desk-core.js";
import {checkItems, deskRows, type DeskRow} from "../../web/desk-model.js";
import type {Session, Snapshot} from "./connection";
import {useSessionRead} from "./session-reads";
import {activeMarket, canReadPlan, checkTarget, planMatches, rowFocus, selectedRow, selectedStep,
  type DeskOpen, type DeskPlan, type DeskSession} from "./desk-state";
import {Box, Button} from "./controls";
import {DecisionTrace} from "./DecisionTrace";
import {listForDay, visibleCount, type DeskList} from "./desk-navigation";
import {theme} from "./theme";

type Context = {data:Snapshot;session:Session;focus:Focus|null;onOpen:DeskOpen;onExpired:()=>void};
type Props = Context & {compact:boolean;onFocus:(f:Focus)=>void;powerAction?:{busy:boolean;onCheck:()=>void}} &
  ({checksOnly:true}|{checksOnly?:false;list?:DeskList;onList:(v:DeskList)=>void;onRowOpen:DeskOpen;
    surface:"home"|"performance"|"hidden";overview:React.ReactNode;summary:React.ReactNode;stackCards:boolean});
type HomeProps = Extract<Props,{checksOnly?:false}>;
const colors={mint:theme.mint,blue:"#a2c8ff",warn:theme.focus,muted:theme.muted};
const marketName=(market:string)=>market==="KR"?"국내":"미국";
const amount=(n:number|null)=>n==null?"미확인":n.toLocaleString("ko-KR")+"주";
const time=(at?:string|null)=>at&&Number.isFinite(Date.parse(at))?
  new Date(at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})+" KST":"시각 미확인";
const direction=(row:DeskRow)=>row.side==="buy"?"매수":row.side==="sell"?"매도":"";
const quote=(data:Snapshot,row:DeskRow)=>data.quotes.find(q=>q.market===row.market&&q.symbol===row.symbol&&q.currency!=="POINT");
const price=(data:Snapshot,row:DeskRow)=>{
  const q=quote(data,row);
  return q?.price!=null?q.price.toLocaleString("ko-KR")+" "+q.currency:"시세 대기";
};

// A late response from another market, day or owner must never supply this selection's proof.
function useRows({data,session,onExpired}:Context,market:Focus["market"],day:string){
  const allowed=canReadPlan(data)&&!!day;
  const query=allowed?"/api/semantic/decisions?market="+market+"&day="+encodeURIComponent(day):null;
  const {value:plan,error,previous}=useSessionRead<DeskPlan>(session,data,onExpired,query,{
    check:result=>planMatches(data,market,day,result),interval:30000,
  });
  const warning=error ? (plan?"판단 갱신 실패 · 이전 판단 자료를 표시합니다.":"판단 자료 조회 실패 · 주문과 후보 기록만 표시합니다.") :
    !plan ? (allowed?"판단 자료 조회 중":"") :
    plan.capture!=="present"?"장전 판단 원본 미확인 · 후보와 주문을 구분해 표시합니다." :
    previous?"이전 판단 자료 표시 · 갱신 중":"";
  return {rows:deskRows(data,market,day,plan?.entries),warning};
}

function Flow({market:m,ctx,list}:{market:DeskSession;ctx:HomeProps;list:DeskList}){
  const step=selectedStep(m,list.step),f={market:m.market,day:m.day};
  const stepTarget=step?.key==="selection"?"전략 설정":step?.key==="model"?"AI 판단 평가":
    step?.key==="power"?"운영 점검":step?.key==="order"||step?.key==="fill"?"거래 일지":null;
  const order=ctx.data.orders.find(o=>o.market===m.market&&o.tradingDate===m.day&&o.source==="preopen"&&o.origin!=="owner_chat"&&o.origin!=="signal");
  const selectedOrder=order && deskRows(ctx.data,m.market,m.day).find(r=>r.orderId===order.id&&r.symbol===order.symbol);
  return <Box title="장전 AI 자동매매">
    <View style={s.buttons}>
      {ctx.data.automation?.markets.map(item=><Button key={item.market} selected={m===item} secondary={m!==item}
        onPress={()=>ctx.onFocus({market:item.market,day:item.day})}>{marketName(item.market)}</Button>)}
      <Text style={s.note}>{m.day} {m.market==="US"?"ET":"KST"} · {m.phase}</Text>
    </View>
    <View style={s.stages}>{m.progress?.steps.map((v,i)=>
      <Pressable key={v.key} accessibilityRole="button" accessibilityState={{selected:step===v}} onPress={()=>ctx.onList({...list,step:v.key})}
        style={({pressed})=>[s.step,pressed&&s.pressed]}>
        <Text style={[s.counter,step===v&&s.activeCounter]}>{i+1}</Text>
        <Text style={s.stageName}>{v.label}</Text>
        <Text style={[s.bold,s.compactStatus,{color:v.tone==="attention"?theme.danger:v.tone==="held"?theme.focus:
          v.tone==="waiting"?theme.muted:theme.mint}]}>{v.status}</Text>
      </Pressable>)}</View>
    <View style={s.progress}>
    <Text style={s.bold}>{m.progress?.headline||m.decision}</Text>
    {step?<View style={s.buttons}>
      <Text selectable style={[s.body,s.fill]}>{step.label} · {step.detail||step.status}{step.at?" · "+time(step.at):""}</Text>
      {stepTarget&&ctx.data.canManageStrategy&&<Button secondary onPress={()=>ctx.onOpen(stepTarget,f)}>{stepTarget}</Button>}
    </View>:<Text style={s.body}>선정 {m.candidates}종목 · 접수 {m.accepted}건 · 매수 체결 {amount(m.buyShares)} · 매도 체결 {amount(m.sellShares)}</Text>}
    </View>
    <Text style={s.note}>AX 지시 제외 · {m.schedule}</Text>
    <View style={s.buttons}>
      {ctx.data.canManageStrategy===true&&<Button secondary onPress={()=>ctx.onOpen("AI 판단 평가",f)}>판단 근거 보기</Button>}
      {selectedOrder&&<Button onPress={()=>ctx.onRowOpen("거래 일지",rowFocus(selectedOrder))}>최근 AI 주문 상세</Button>}
    </View>
  </Box>;
}

function Checks(ctx:Props){
  const {data,onOpen,checksOnly,powerAction}=ctx;
  const [limit,setLimit]=useState(20);
  if(data.canManageStrategy!==true)return null;
  const checks=checkItems(data),p=data.automation?.usBuyingPower;
  return <>
    {(checksOnly||checks.length>0)&&<View style={s.stack}>
      {checksOnly&&<Box title="계좌와 서버">
        <Text style={s.bold}>{data.automation?.permission||"주문 상태 확인 대기"}</Text>
        <Text style={s.note}>{data.automation?.heartbeat||"작업 기록 대기"} · 최근 잔고 {time(data.asOf)}</Text>
      </Box>}
      {checks.slice(0,checksOnly?limit:1).map((item,i)=>{
        const target=checkTarget(data,item);
        return <View key={item.orderId??String(i)} style={s.alert}>
          <View style={s.fill}>
            <Text style={[s.bold,{color:theme.focus}]}>{item.title}</Text>
            <Text selectable style={s.body}>{item.detail}</Text>
            {checksOnly&&<Text style={s.note}>{time(item.at)}</Text>}
          </View>
          <Button secondary onPress={()=>onOpen(target.page,target.focus)}>{target.page==="거래 일지"?"주문·체결":target.page}</Button>
          {!checksOnly&&<Button secondary onPress={()=>onOpen("운영 점검")}>{"점검 전체 "+checks.length+"건"}</Button>}
        </View>;
      })}
      {checksOnly&&!checks.length&&<Text style={s.note}>현재 확인한 범위에 점검 항목이 없습니다.</Text>}
      {checksOnly&&limit<checks.length&&<Button secondary onPress={()=>setLimit(limit+20)}>점검 더 보기</Button>}
    </View>}
    {checksOnly&&<>
      <Text style={s.note}>최근 주문 200건 범위 · 접수 상태만으로 재주문하지 마세요.</Text>
      {data.automation?.markets.map(m=><Box key={m.market} title={marketName(m.market)+" · "+m.day}>
        <Text style={s.bold}>{m.phase} · {m.progress?.headline||m.decision}</Text>
        <Text style={s.note}>{m.schedule}</Text>
        <Button secondary onPress={()=>onOpen("운용 데스크",{market:m.market,day:m.day})}>데스크에서 확인</Button>
      </Box>)}
      {p&&<Box title="미국 주식 구매력">
        <Text style={s.bold}>{p.day} · 확인 {p.verified} / {p.total}종목 · 1주 이상 매수 가능 {p.buyable}종목</Text>
        <Text style={s.note}>{p.previousDay||p.status==="stale"?"이전 조회 · ":""}{time(p.checkedAt)} · {p.reason}</Text>
        {powerAction&&<Button secondary disabled={powerAction.busy||p.status==="checking"} onPress={powerAction.onCheck}>미국 구매력 조회</Button>}
      </Box>}
    </>}
  </>;
}

function Detail({ctx,row:r,marketView=false}:{ctx:Context;row:DeskRow;marketView?:boolean}){
  const {data,session,onExpired,onOpen}=ctx,f=rowFocus(r,ctx.focus),q=quote(data,r);
  const values=[["제안",amount(r.proposed)],["서버 허용",amount(r.allowed)],
    ["접수",r.receipt?amount(r.quantity):r.orderId?"확인 필요":"접수 근거 없음"],["누적 체결",r.orderId?amount(r.filled):"해당 없음"]];
  return <View style={s.stack}>
    {!marketView&&q&&<View><Text style={s.price}>{price(data,r)}</Text><Text style={s.note}>최근 시세 · {time(q.sourceTime||q.asOf)}</Text></View>}
    <Text style={[s.bold,{color:colors[r.tone]}]}>{r.day} · {r.origin} · {direction(r)} {r.status}</Text>
    <View style={s.buttons}>{values.map(([label,value])=><View key={label} style={s.metric}>
      <Text style={s.note}>{label}</Text><Text style={s.bold}>{value}</Text>
    </View>)}</View>
    <Text selectable style={s.body}>{r.reason}</Text>
    {r.updatedAt&&<Text style={s.note}>최근 관측 {time(r.updatedAt)}</Text>}
    {r.balance&&<Text style={s.note}>{r.balance.status} · {r.balance.detail}</Text>}
    <View style={s.buttons}>
      {!marketView&&!!r.symbol&&<Button onPress={()=>onOpen("시장·후보",f)}>종목 분석</Button>}
      {r.orderId&&<Button secondary onPress={()=>onOpen("거래 일지",f)}>주문·체결 보기</Button>}
      {!!r.symbol&&<Button secondary onPress={()=>onOpen("보유 자산",f)}>보유 자산</Button>}
      {!!r.symbol&&<Button secondary onPress={()=>onOpen("포트폴리오",f)}>종목 성과</Button>}
      {canReadPlan(data)&&<>
        <Button secondary onPress={()=>onOpen("AX·보고서",f)}>AX에 질문</Button>
        <Button secondary onPress={()=>onOpen("AX·보고서",f,true)}>보고서 미리보기</Button>
      </>}
    </View>
    {canReadPlan(data)&&r.decisionRef&&<DecisionTrace key={r.decisionRef} session={session} onExpired={onExpired}
      decision={r.decisionRef} asOf={f.asOf}/>}
  </View>;
}

export function MarketAnalysis(ctx:Context & {focus:Focus;onFocus:(f:Focus)=>void}){
  const {focus:f,data,onOpen}=ctx;
  const {rows,warning}=useRows(ctx,f.market,f.day);
  const items=rows.filter(r=>r.symbol===f.symbol),r=selectedRow(items,f);
  const stock={market:f.market,day:f.day,symbol:f.symbol,name:f.name};
  const holdings=data.holdings.filter(h=>h.market===f.market&&h.symbol===f.symbol);
  return <View style={s.stack}>
    <Text style={s.note}>{f.day} 현지 거래일 · 최근 잔고 {holdings.length===1?amount(holdings[0].quantity):"수량 미확인"} · 개별 주문 반영 여부는 별도 확인</Text>
    {!!warning&&<Text style={s.note}>{warning}</Text>}
    {r?<Detail ctx={ctx} row={r} marketView/>:<>
      <Text style={s.note}>{items.length?"같은 종목의 기록을 선택하세요.":"이 거래일에 연결된 기록이 없습니다."}</Text>
      <View style={s.buttons}>
        {items.map(v=><Button secondary key={v.key} onPress={()=>ctx.onFocus(rowFocus(v))}>
          {[v.origin,direction(v),v.status,v.orderId||v.candidateId].filter(Boolean).join(" · ")}</Button>)}
        <Button secondary onPress={()=>onOpen("보유 자산",stock)}>보유 자산</Button>
        <Button secondary onPress={()=>onOpen("포트폴리오",stock)}>종목 성과</Button>
        {canReadPlan(data)&&<>
          <Button secondary onPress={()=>onOpen("AX·보고서",stock)}>AX에 질문</Button>
          <Button secondary onPress={()=>onOpen("AX·보고서",stock,true)}>보고서 미리보기</Button>
        </>}
      </View>
    </>}
  </View>;
}

function DayDesk({ctx,market:m}:{ctx:HomeProps;market:DeskSession}){
  const list=listForDay(m,ctx.list),filter=list.filter;
  const {rows,warning}=useRows(ctx,m.market,m.day);
  const visible=rows.filter(r=>!filter||r.origin===filter);
  const focus=ctx.focus;
  const selected=selectedRow(visible,focus)??(!focus?.orderId&&!focus?.candidateId&&!focus?.decisionRef&&!focus?.symbol?visible[0]:undefined);
  const limit=visibleCount(visible,selected,list.limit);
  const detail=selected?<Box title={selected.name+" "+selected.symbol}>
    <Detail key={selected.key} ctx={{...ctx,onOpen:ctx.onRowOpen}} row={selected}/>
  </Box>:null;
  return <View style={s.stack}>
    <View style={ctx.compact?s.stack:s.split}>
      <View style={ctx.compact?undefined:s.fill}>
        <Box title={"종목별 운용 현황 · "+visible.length}>
          <View style={s.buttons}>{["",...new Set(rows.map(r=>r.origin))].map(origin=>
            <Button key={origin} secondary={filter!==origin} selected={filter===origin} onPress={()=>{
              ctx.onList({...list,filter:origin,limit:12});ctx.onFocus({market:m.market,day:m.day});
            }}>{origin||"전체"}</Button>)}</View>
          {!!warning&&<Text style={s.note}>{warning}</Text>}
          {!visible.length&&<Text style={s.note}>이 범위에 확인된 기록이 없습니다.</Text>}
          {visible.slice(0,limit).map(r=><React.Fragment key={r.key}>
            <Pressable accessibilityRole="button" accessibilityState={{selected:r===selected}} onPress={()=>ctx.onFocus(rowFocus(r))}
              style={({pressed})=>[s.line,r===selected&&s.selected,pressed&&s.pressed]}>
              <View style={s.fill}><Text style={s.bold}>{r.name}</Text><Text style={s.note}>{r.symbol}</Text></View>
              <Text style={[s.body,s.fill]}>{r.symbol?price(ctx.data,r):""}</Text>
              <View style={s.fill}><Text style={s.body}>{direction(r)||"판단"} {r.proposed==null&&r.quantity==null?"":amount(r.proposed??r.quantity)}</Text><Text style={s.note}>{r.origin}</Text></View>
              <Text style={[s.bold,s.fill,{color:colors[r.tone]}]}>{r.status}</Text>
            </Pressable>
            {ctx.compact&&r===selected&&detail}
          </React.Fragment>)}
          {visible.length>limit&&<Button secondary onPress={()=>ctx.onList({...list,limit:limit+12})}>종목 더 보기</Button>}
          <Text style={s.note}>최근 주문 200건과 후보 100건 범위 · {m.day} 현지 거래일</Text>
        </Box>
      </View>
      {!ctx.compact&&<View style={s.right}>{detail??<Text style={s.note}>목록에서 확인할 종목을 선택하세요.</Text>}</View>}
    </View>
  </View>;
}

export function UnifiedDesk(ctx:Props){
  const {data,focus,checksOnly}=ctx;
  const active=activeMarket(data,focus);
  if(checksOnly)return <View style={s.stack}><Checks {...ctx}/></View>;
  // Keep the chart at one React position for the authenticated dashboard.
  // Hidden sections do not mount order controls or run decision queries.
  const home=ctx.surface==="home", split=home&&!ctx.stackCards;
  const hidden=ctx.surface==="hidden";
  // display:none unloads the Windows XAML island and loses the frame bridge.
  return <View pointerEvents={hidden?"none":"auto"} accessibilityElementsHidden={hidden}
    importantForAccessibility={hidden?"no-hide-descendants":"auto"}
    style={hidden?{position:"absolute",height:0,left:0,right:0,overflow:"hidden",opacity:0}:s.stack}>
    <View style={split?s.deskPane:s.stack}>
      <View style={split?s.half:s.full}>{ctx.overview}</View>
      {home&&<View style={split?s.half:s.full}>
        {active?<Flow market={active} ctx={ctx} list={listForDay(active,ctx.list)}/>:
          <Text style={s.note}>시장별 운용 기록을 기다리고 있습니다.</Text>}
      </View>}
    </View>
    {home&&<Checks {...ctx}/>}
    {home&&ctx.summary}
    {home&&active&&<DayDesk key={active.market+"/"+active.day} market={active} ctx={ctx}/>}
  </View>;
}

const s=StyleSheet.create({
  // Returning from a full-width chart must not carry the WebView's previous
  // intrinsic size into the two-column flex calculation.
  deskPane:{width:"100%",flexDirection:"row",justifyContent:"space-between",alignItems:"flex-start"},
  half:{width:"49%",minWidth:0,maxWidth:"49%"},
  full:{width:"100%",minWidth:0},
  stack:{gap:16},buttons:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:8},
  fill:{flex:1,minWidth:0},split:{flexDirection:"row",alignItems:"flex-start",gap:14},right:{width:"34%",minWidth:310},
  alert:{flexDirection:"row",alignItems:"center",gap:12,padding:14,borderWidth:1,borderColor:theme.focus,
    borderRadius:10,backgroundColor:theme.caution},
  line:{flexDirection:"row",alignItems:"center",gap:10,borderRadius:7,borderWidth:1,borderColor:theme.border,padding:11},
  stages:{flexDirection:"row",alignItems:"flex-start",flexWrap:"wrap",gap:6,paddingVertical:7},
  step:{minWidth:62,flex:1,alignItems:"center",gap:5},
  counter:{width:29,height:29,lineHeight:28,textAlign:"center",borderRadius:15,fontSize:14,fontWeight:"700",color:theme.mint,backgroundColor:theme.selected},
  activeCounter:{color:theme.nav,backgroundColor:theme.mint},
  stageName:{fontSize:13,color:theme.text,textAlign:"center",fontWeight:"600"},
  compactStatus:{fontSize:12,lineHeight:17,textAlign:"center"},
  progress:{backgroundColor:theme.panel2,borderRadius:10,padding:13,gap:8},
  selected:{backgroundColor:theme.selected,borderColor:theme.mint},pressed:{opacity:0.74},
  metric:{minWidth:110,flex:1,gap:3},price:{fontSize:24,color:theme.text,fontWeight:"700"},
  note:{fontSize:13,color:theme.muted},body:{fontSize:14,color:theme.text},bold:{fontSize:15,fontWeight:"700",color:theme.text}
});
