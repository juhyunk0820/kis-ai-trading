import React,{useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,View} from 'react-native';
import {Box,Button} from './controls';
import {HttpError,request,type Session} from './connection';
import {theme} from './theme';

type Key={market:'US'|'KR';day:string;split:'review'|'holdout'|'pending'};
type Entry=Key&{marker:string;revision:string;available:boolean;reason:string|null};
type Listing={items:Entry[];note:string};
type Row={ref:string;symbol:string|null;before:string;after:string;qtyBefore:number|null;qtyAfter:number|null;
  rawBefore:string;rawAfter:string;requestedBefore:number|null;requestedAfter:number|null;
  oldBlock:string|null;newBlock:string|null;changed:boolean;reason:string;extra:number;check:string|null;
  levels:{horizon:number;stockPct:number|null;relativePct:number|null;benchmarkPct:number|null;reason:string|null}[]};
type Result=Key&{id:string;simulated:true;orders:0;elapsedMs:number;calls:0;costUsd:0;
  counts:{before:number;after:number;changed:number};rows:Row[];note:string;marketHolds?:{buy:boolean;sell:boolean}};
const path='/api/ai/quality/shadow';
const names=new Map(Object.entries({buy:'매수',sell:'매도',hold:'명시 보류',market_hold:'시장 보류',unselected:'미선정',
  invalid:'판단 무효',risk:'위험 한도',unknown:'구매력 미확인',quantity:'수량 제한',budget:'공동 예산',stopped:'정지',reduced:'축소',
  missing:'근거 미확인',counter:'반대 근거',holding:'보유 수량 초과',held:'보유량 미확인',stale:'구매력 만료'}));
const label=(v:string|null)=>v&&names.get(v)||v||'—';
const call=(kind:string,qty:number|null)=>label(kind)+(qty==null?'':' '+qty.toLocaleString('ko-KR')+'주');
const verified=(kind:string,qty:number|null,block:string|null)=>kind==='hold'&&block?'차단 ('+label(block)+')':call(kind,qty);
const pct=(n:number|null,suffix='%')=>n==null||!Number.isFinite(n)?'미확인':(n>0?'+':'')+n.toFixed(2)+suffix;
const title=(r:Key)=>(r.market==='US'?'미국':'국내')+' · '+r.day+' · '+(r.split==='review'?'검토용':r.split==='holdout'?'독립 평가':'표본 구분 보류');

function Detail({row:r}:{row:Row}){
  const [open,set]=useState(r.changed);
  const before=verified(r.before,r.qtyBefore,r.oldBlock),after=verified(r.after,r.qtyAfter,r.newBlock);
  return <View style={s.card}>
    <View style={s.row}>
      <Text style={s.bold}>{r.symbol||r.ref}</Text>
      <Text style={r.changed?s.em:s.text}>검증 후 · {before} → {after}</Text>
      <Button secondary selected={open} onPress={()=>set(!open)}>{open?'접기':'근거와 성과'}</Button>
    </View>
    {open&&<>
      <Text style={s.text}>기존 · 원 제안 {call(r.rawBefore,r.requestedBefore)} → 검증 후 {before}</Text>
      <Text style={s.text}>모사 · 원 제안 {call(r.rawAfter,r.requestedAfter)} → 검증 후 {after}</Text>
      <Text style={s.text}>보강 근거 {r.extra}건 · {r.reason}</Text>
      {!!r.check&&<Text style={s.warn}>제출 조건 · {r.check}</Text>}
      {r.levels.map(l=><View key={l.horizon} style={s.row}>
        <Text style={s.bold}>{l.horizon}일</Text>
        <Text style={s.text}>종목 {pct(l.stockPct)}</Text>
        <Text style={s.note}>지수 {pct(l.benchmarkPct)}</Text>
        <Text style={s.em}>상대 {pct(l.relativePct,'%p')}</Text>
        {!!l.reason&&<Text style={s.warn}>{l.reason}</Text>}
      </View>)}
    </>}
  </View>;
}
function Summary({data:d}:{data:Result}){
  const mature=d.rows.filter(r=>r.levels.some(v=>v.horizon===20&&Number.isFinite(v.relativePct))).length;
  return <>
    <Text style={s.bold}>{title(d)}</Text>
    <View style={s.row}><Text style={s.text}>검증 통과 · 기존 {d.counts.before}건 → 모사 {d.counts.after}건</Text>
      <Text style={s.em}>변경 {d.counts.changed}건</Text></View>
    {!!d.marketHolds&&<Text style={s.note}>기존 시장 보류 · 매수 {d.marketHolds.buy?'있음':'없음'} · 매도 {d.marketHolds.sell?'있음':'없음'}</Text>}
    <Text style={s.note}>규칙 모사 · 모델 호출 0회 · 0 USD · 주문 0건 · {Math.round(d.elapsedMs)}ms</Text>
    <Text style={s.note}>20거래일 상대 성과 확인 {mature} / {d.rows.length}건 · 매수 방향 기준이며 실제 체결 손익과 구분합니다.</Text>
    <Text style={s.note}>{d.note}</Text>
    {!mature&&<Text style={s.warn}>20거래일 판단 보류 · 필요한 종가와 기준 지수가 확보된 표본이 없습니다.</Text>}
    {d.rows.map(r=><Detail key={r.ref} row={r}/>)}
    <Text style={s.note}>실험 ID · {d.id}</Text>
  </>;
}

export function Shadow({session,onExpired}:{session:Session;onExpired:()=>void}){
  const [list,save]=useState<Listing>(),[result,show]=useState<Result>(),[message,warn]=useState('');
  const [excluded,expand]=useState(false),[busy,wait]=useState(false),[selection,select]=useState('');
  const guard=useRef(false),generation=useRef(0);
  async function load(item?:Entry){
    if(guard.current||item&&!item.available)return;
    const mine=++generation.current;
    guard.current=true;wait(true);warn('');show(undefined);select(item?.marker??'');
    try{
      if(!item){
        save(undefined);expand(false);
        const data=await request<Listing>(session.base,path,session.token);
        if(mine===generation.current)save(data);
      }else{
        const data=await request<Result>(session.base,path,session.token,{marker:item.marker,revision:item.revision});
        if(mine!==generation.current)return;
        if(data.simulated!==true||data.orders!==0||data.calls!==0||data.costUsd!==0)throw Error('격리 실행 결과를 확인할 수 없습니다.');
        if(data.market!==item.market||data.day!==item.day||data.split!==item.split)throw Error('회차가 변경되었습니다. 목록을 다시 조회하세요.');
        show(data);
      }
    }catch(e){
      if(mine!==generation.current)return;
      if(e instanceof HttpError&&e.status===401)return onExpired();
      if(e instanceof HttpError&&e.status===403)save(undefined);
      warn(e instanceof Error?e.message:'비교를 완료할 수 없습니다.');
    }finally{if(mine===generation.current){guard.current=false;wait(false);}}
  }
  useEffect(()=>{
    void load();
    return ()=>{generation.current++;guard.current=false;};
  },[session.base,session.token]);
  const ready=list?.items.filter(r=>r.available)??[],missing=list?.items.filter(r=>!r.available)??[];
  return <Box title="장전 판단 병행 비교">
    <Text style={s.note}>과거 장전 입력과 근거 보강 규칙 비교 · 모의 전용 · 자동매매 설정 유지</Text>
    <Text style={s.note}>최근 40회 중 자동으로 고정한 집단의 구분만 표시합니다. 구분을 보류한 회차도 원본이 확인되면 개별 비교할 수 있습니다.</Text>
    <View style={s.row}>
      <Button secondary disabled={busy} onPress={()=>void load()}>목록 새로고침</Button>
      {!!list&&<Text style={s.note}>검증된 회차 {ready.length} / {list.items.length}건 · 독립 평가 {ready.filter(r=>r.split==='holdout').length}건</Text>}
    </View>
    {!!message&&<Text accessibilityRole="alert" style={s.warn}>{message}</Text>}
    {busy&&<Text style={s.note}>{selection?'동일 조건 비교 중…':'원본과 판본 확인 중…'}</Text>}
    {list&&<>
      <Text style={s.note}>{list.note}</Text>
      <View style={s.row}>{ready.map(item=><Button key={item.marker} disabled={busy} selected={item.marker===selection}
        secondary={item.marker!==selection} onPress={()=>void load(item)}>{title(item)}</Button>)}</View>
      {!ready.length&&<Text style={s.warn}>비교 가능한 회차가 없습니다.</Text>}
      {!!missing.length&&<Button secondary selected={excluded} onPress={()=>expand(!excluded)}>{excluded?'제외 사유 닫기':'제외된 회차 '+missing.length+'건'}</Button>}
      {excluded&&missing.map(r=><Text style={s.note} key={r.marker}>{title(r)} · {r.reason||'원본 미확인'}</Text>)}
    </>}
    {result&&<Summary data={result}/>}
  </Box>;
}
const s=StyleSheet.create({
  row:{flexDirection:'row',alignItems:'center',gap:9,flexWrap:'wrap'},
  note:{color:theme.muted,lineHeight:20,flexShrink:1},text:{color:theme.text,lineHeight:20,flexShrink:1},
  em:{color:theme.mint,fontWeight:'600'},bold:{color:theme.text,fontWeight:'600',fontSize:15},
  warn:{color:theme.focus,lineHeight:20,flexShrink:1},
  card:{gap:9,backgroundColor:theme.panel2,borderRadius:8,padding:13}
});
