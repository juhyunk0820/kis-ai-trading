import React,{useEffect,useRef,useState} from 'react';
import {AppState,StyleSheet,Text,View} from 'react-native';
import {Box,Button} from './controls';
import {theme} from './theme';
import {when} from './ontology-text';
import {HttpError,request,type Session} from './connection';

type Metric={label:string;value:string;note:string;state:'ok'|'warning'|'pending'};
type Report={asOf:string;performance:Metric[];risk:Metric[];coverage:Metric[];
  unresolved:{id:string;market:string;symbol:string;day:string;status:string;note:string}[]|null};
const sections=[['performance','성과','마감 평가 검증본'],['risk','위험','현재 저장된 계좌·주문 자료'],
  ['coverage','판단 자료','판단 원본과 연결 상태']] as const;

function Group({items,title,source}:{items:Metric[];title:string;source:string}){
  const alerts=items.filter(m=>m.state==='warning').length;
  const pending=items.filter(m=>m.state!=='ok'&&m.state!=='warning').length;
  const [open,toggle]=useState(alerts>0);
  return <View style={s.group}>
    <View style={s.row}>
      <Button secondary selected={open} onPress={()=>toggle(!open)}>{title+(open?' 접기':' 보기')}</Button>
      <Text style={s.note}>{source}</Text>
      <Text style={alerts||pending||!items.length?s.warning:s.ok}>{items.length?
        items.length+'개 중 주의 '+alerts+' · 미확인 '+pending:'자료 미확인'}</Text>
    </View>
    {open&&items.map((m,i)=><View key={i} style={s.line}>
      <View style={s.row}><Text style={s.title}>{m.label}</Text><Text style={s.text}>{m.value}</Text>
        <Text style={m.state==='ok'?s.ok:s.warning}>{m.state==='ok'?'확인':m.state==='warning'?'주의':'미확인'}</Text></View>
      {!!m.note&&<Text style={s.note}>{m.note}</Text>}
    </View>)}
  </View>;
}

function Unresolved({list}:{list:Report['unresolved']}){
  if(list===null)return <Text accessibilityRole="alert" style={s.warning}>미해결 대사 목록 조회 실패 · 주문 상태를 확인하지 못했습니다.</Text>;
  if(!list.length)return <Text style={s.note}>미해결 대사 내역이 없습니다.</Text>;
  return <View style={s.group}>
    <Text style={s.warning}>미해결 대사 {list.length}건</Text>
    {list.map((r,i)=><View key={i} style={s.line}>
      <View style={s.row}>
        <Text style={s.title}>{r.market==='US'?'미국':r.market==='KR'?'국내':r.market} · {r.symbol}</Text>
        <Text style={s.warning}>{r.day||'거래일 미확인'}</Text></View>
      <Text style={s.text}>{r.note}</Text><Text style={s.note}>주문 참조 · {r.id}</Text>
    </View>)}
  </View>;
}

export function Oversight({session,onExpired}:{session:Session;onExpired:()=>void}){
  const [data,setData]=useState<Report>(),[busy,wait]=useState(false),[error,warn]=useState('');
  const generation=useRef(0),running=useRef(false);
  const open=busy||!!data||!!error;
  function clear(){
    generation.current++;running.current=false;
    setData(undefined);wait(false);warn('');
  }
  useEffect(()=>{
    clear();
    const listener=AppState.addEventListener('change',state=>{if(state!=='active')clear();});
    return ()=>{listener.remove();generation.current++;};
  },[session.base,session.token]);
  async function load(){
    if(running.current)return;
    const mine=++generation.current;
    running.current=true;wait(true);setData(undefined);warn('');
    try{
      const r=await request<Report>(session.base,'/api/ai/quality/oversight',session.token);
      if(mine!==generation.current)return;
      if(!Number.isFinite(Date.parse(r?.asOf))||sections.some(([key])=>!Array.isArray(r[key]))||
        !(r.unresolved===null||Array.isArray(r.unresolved)))throw Error('점검 자료 형식을 확인할 수 없습니다.');
      setData(r);
    }catch(e){
      if(mine!==generation.current)return;
      if(e instanceof HttpError&&e.status===401)return onExpired();
      warn('점검 조회 실패 · '+(e instanceof Error?e.message:'잠시 뒤 다시 조회하세요.'));
    }finally{if(mine===generation.current){running.current=false;wait(false);}}
  }
  return <Box title="성과·위험 점검">
    <View style={s.row}>
      <Button secondary={open} disabled={busy} onPress={()=>void load()}>{open?'점검 새로고침':'점검 열기'}</Button>
      {open&&<Button secondary onPress={clear}>점검 닫기</Button>}
      <Text style={s.note}>오너 조회 전용 · 주문·전략·한도를 변경하지 않습니다.</Text>
    </View>
    {busy&&<Text style={s.note}>점검 자료를 확인하고 있습니다…</Text>}
    {!!error&&<Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
    {data&&<>
      <Text style={s.note}>점검 시각 · {when(data.asOf)}</Text>
      <Unresolved list={data.unresolved}/>
      {sections.map(([key,title,source])=><Group key={key} items={data[key]} title={title} source={source}/>)}
    </>}
  </Box>;
}

const s=StyleSheet.create({
  row:{flexDirection:'row',alignItems:'center',gap:10,flexWrap:'wrap'},
  group:{gap:8,backgroundColor:theme.panel2,padding:12,borderRadius:8},
  line:{gap:5,borderTopWidth:1,borderTopColor:theme.border,paddingTop:9},
  note:{color:theme.muted,lineHeight:20,flexShrink:1},text:{color:theme.text,lineHeight:21,flexShrink:1},
  title:{color:theme.text,fontWeight:'600',fontSize:15,flexShrink:1},
  ok:{color:theme.mint,fontWeight:'600'},warning:{color:theme.focus,fontWeight:'600',flexShrink:1}
});
