import React,{useEffect,useRef,useState} from 'react';
import {AppState,Linking,StyleSheet,Text,TextInput,View} from 'react-native';
import {Button,Box} from './controls';
import {theme} from './theme';
import {HttpError,request,type Session} from './connection';
import {when} from './ontology-text';
import {articleLink,checkedDetail,formats,groups,graphEndpoint,graphRequest,type Answer,type Anchor,type Availability,type Fact,type Inputs} from './graph-text';

type Access={session:Session;onExpired:()=>void};
type Ticket=ReturnType<typeof graphRequest>;
type Result={ticket:Ticket;reply:Extract<Answer,{status:'ready'}>};
const makeId=()=>['graph',Date.now().toString(36),Math.random().toString(36).slice(2),Math.random().toString(36).slice(2)].join('_');

function useAvailability({session,onExpired}:Access){
  const [cap,set]=useState<Availability>(),[error,warn]=useState(''),[n,reload]=useState(0);
  useEffect(()=>{
    let current=true;
    set(undefined);warn('');
    request<Availability>(session.base,graphEndpoint,session.token).then(v=>{if(current)set(v);})
      .catch(e=>{
        if(!current)return;
        if(e instanceof HttpError&&e.status===401)return onExpired();
        warn('오너 권한과 서버의 근거 추적 지원 여부를 확인하세요.');
      });
    return ()=>{current=false;};
  },[session.base,session.token,n]);
  return {cap,error,reload:()=>reload(x=>x+1)};
}
export function GraphComparison(access:Access){
  const {cap,error,reload}=useAvailability(access);
  const comparison=cap?.comparison;
  return <Box title="검색 품질 비교">
    <Text style={s.note}>{error||comparison?.title||(cap?'비교 결과가 아직 없습니다.':'비교 기록 확인 중…')}</Text>
    {comparison?.rows.map((r,i)=><View key={i} style={s.card}>
      <Text style={s.title}>{r.name}</Text>
      <View style={s.row}><Text style={s.body}>기존 AX  {r.a}</Text><Text style={s.accent}>근거 추적  {r.b}</Text></View>
      {!!r.note&&<Text style={s.note}>{r.note}</Text>}
    </View>)}
    {!!comparison?.note&&<Text style={s.note}>{comparison.note}</Text>}
    <Button secondary onPress={reload}>비교 기록 새로고침</Button>
  </Box>;
}

type GraphProps=Access&{anchor?:Anchor;draft?:import('./graph-text').DeskDraft;preview?:boolean;onRelease?:()=>void};
export function GraphRead(props:GraphProps){
  const {session,anchor}=props;
  const previous=useRef({token:session.token,rev:0});
  if(previous.current.token!==session.token)previous.current={token:session.token,rev:previous.current.rev+1};
  return <GraphForm key={JSON.stringify([session.base,previous.current.rev,anchor,props.draft,props.preview])} {...props}/>;
}

function GraphForm({session,onExpired,anchor,draft,onRelease,preview:initialPreview}:GraphProps){
  const {cap,error,reload}=useAvailability({session,onExpired});
  const [form,edit]=useState<Inputs>({market:anchor?.market??draft?.market??'KR',kind:initialPreview?'trade_review':'graph',day:'',symbol:'',asOf:'',
    question:anchor||draft?'선택한 기록의 판단 근거와 주문 접수 및 누적 체결 결과를 알려줘.':'',useModel:false,semantic:false});
  const [result,show]=useState<Result>(),[detail,inspect]=useState<Fact>();
  const [choices,suggest]=useState<string[]>([]),[notice,notify]=useState(''),[busy,loading]=useState(false);
  const generation=useRef(0),active=useRef(false),ticket=useRef<Ticket|undefined>(undefined);
  function clear(){
    generation.current++;active.current=false;ticket.current=undefined;
    loading(false);show(undefined);inspect(undefined);suggest([]);notify('');
  }
  function change(patch:Partial<Inputs>){clear();edit(x=>({...x,...patch}));}
  useEffect(()=>{
    const listener=AppState.addEventListener('change',state=>{if(state!=='active')change({useModel:false,semantic:false});});
    return ()=>{generation.current++;listener.remove();};
  },[]);
  useEffect(()=>{
    if(!result)return;
    const timer=setTimeout(()=>{clear();notify('확인 시간이 지나 결과를 닫았습니다. 다시 조회하세요.');},300000);
    return ()=>clearTimeout(timer);
  },[result]);
  const preview=form.kind!=='graph';
  const allowed=preview?cap?.preview:cap?.read;
  async function run(factId?:string,openArticle=false){
    if(!cap||!allowed||active.current)return;
    if(factId&&detail?.id===factId&&!openArticle){inspect(undefined);return;}
    const mine=++generation.current;
    active.current=true;loading(true);inspect(undefined);notify('');suggest([]);
    if(!factId)show(undefined);
    try{
      const job=factId?result?.ticket:ticket.current??graphRequest(form,cap,makeId(),anchor,draft);
      if(!job||factId&&!result)return;
      ticket.current=job;
      const body=factId?{...job.body,recheck:true}:job.body;
      const reply=await request<Answer>(session.base,job.path,session.token,body);
      if(mine!==generation.current)return;
      ticket.current=undefined;
      if(reply.status!=='ready'){
        show(undefined);notify(reply.reason);suggest(reply.status==='clarify'?reply.choices??[]:[]);return;
      }
      if(factId&&result){
        const checked=checkedDetail(result.reply,reply,factId);
        if(!checked){show(undefined);notify('근거 또는 열람 권한이 변경되어 결과를 닫았습니다.');return;}
        inspect(checked);
        if(openArticle){
          const url=articleLink(checked.url);
          if(url)await Linking.openURL(url).catch(()=>{if(mine===generation.current)notify('기사 원문을 열 수 없습니다.');});
        }
        return;
      }
      show({ticket:job,reply});
    }catch(e){
      if(mine!==generation.current)return;
      show(undefined);
      if(e instanceof HttpError&&e.status===401)return onExpired();
      if(e instanceof HttpError&&e.status===403){ticket.current=undefined;reload();}
      notify(e instanceof Error?e.message:'근거를 확인할 수 없습니다.');
    }finally{if(mine===generation.current){active.current=false;loading(false);}}
  }
  if(!cap)return <Box title="근거 추적"><Text style={s.note}>{error||'오너 권한과 조회 범위 확인 중…'}</Text>
    {!!error&&<Button secondary onPress={reload}>다시 확인</Button>}</Box>;
  const input=(key:'day'|'symbol'|'asOf',label:string,hint:string,max:number)=><View style={s.field}>
    <Text style={s.note}>{label}</Text><TextInput style={s.input} accessibilityLabel={label}
      placeholderTextColor={theme.muted} value={form[key]} maxLength={max} placeholder={hint} onChangeText={v=>change({[key]:v})}/>
  </View>;
  const semantic=cap.embedding&&!anchor&&!draft&&!form.symbol.trim()&&!!form.question.trim();
  return <View style={s.stack}>
    <Box title={anchor?'이 판단에 질문':'근거 추적 · 오너 전용'}>
      {!anchor&&initialPreview!==false&&<View style={s.row}>{formats.filter(([key])=>
        (initialPreview!==true||key!=='graph')&&(!draft||key==='graph'||key==='trade_review')).map(([key,name])=>
        <Button key={key} secondary={form.kind!==key} selected={form.kind===key} disabled={key==='graph'?!cap.read:!cap.preview}
          onPress={()=>change({kind:key,useModel:false,semantic:false,question:draft?form.question:'',symbol:''})}>{key==='graph'?name:name+' 미리보기'}</Button>)}</View>}
      <Text style={s.note}>{preview?'미발행 · 보관함과 Lab에 게시하지 않습니다.':'읽기 전용 · 주문과 설정 변경을 실행하지 않습니다.'}</Text>
      {anchor?<Text style={s.accent}>{anchor.day} · {anchor.market} · {when(anchor.asOf)}</Text>:draft?<View style={s.row}>
        <Text selectable style={s.accent}>{[draft.day,draft.market,draft.symbol,draft.decision,draft.asOf?when(draft.asOf):'최신 관측'].filter(Boolean).join(' · ')}</Text>
        {onRelease&&<Button secondary onPress={onRelease}>연결 해제</Button>}
      </View>:<>
        <View style={s.row}>{(['KR','US'] as const).map(m=><Button key={m} selected={form.market===m}
          secondary={form.market!==m} onPress={()=>change({market:m,symbol:'',day:''})}>{m==='KR'?'국내':'미국'}</Button>)}
          <Text style={s.note}>입력을 비우면 현재 시각과 현지 날짜를 사용합니다.</Text>
        </View>
        <View style={s.row}>{input('day','거래소 현지 거래일','YYYY-MM-DD',10)}
          {form.kind!=='portfolio'&&input('symbol','종목 코드 또는 이름',form.market==='KR'?'예) 005930':'예) NVDA',60)}
          {input('asOf','결과 기준 시각 (KST)','YYYY-MM-DD HH:mm',19)}</View>
      </>}
      <TextInput accessibilityLabel="근거 추적 질문" style={[s.input,s.question]} value={form.question} multiline maxLength={600}
        placeholderTextColor={theme.muted} placeholder={preview?'확인할 내용 (선택)':'예) 이 종목의 매수 판단에 어떤 자료가 전달됐어?'}
        onChangeText={question=>change({question})}/>
      <View style={s.row}>
        <Button secondary={!form.useModel} disabled={!cap.paid} selected={form.useModel}
          onPress={()=>change({useModel:!form.useModel})}>{'GPT 정렬 · '+(form.useModel?'켬':'끔')}</Button>
        <Button secondary={!(semantic&&form.semantic)} disabled={!semantic} selected={!!semantic&&form.semantic}
          onPress={()=>change({semantic:!form.semantic})}>{'의미 검색 · '+(semantic&&form.semantic?'켬':'끔')}</Button>
        <Text style={s.note}>{form.useModel||semantic&&form.semantic?'유료 옵션 · 실행 시 API 비용 발생 가능':'기본 조회 · 외부 모델 호출 없음'}</Text>
      </View>
      {!allowed&&<Text style={s.note}>현재 이 조회 경로가 중지되어 있습니다.</Text>}
      <View style={s.row}>
        <Button disabled={!allowed||busy||!preview&&!form.question.trim()} onPress={()=>void run()}>
          {busy?'근거 확인 중…':preview?'미리보기 열기':'근거 조회'}</Button>
        {!!result&&<Button secondary onPress={clear}>결과 닫기</Button>}
        {!!notice&&<Text style={s.warn} accessibilityRole="alert">{notice}</Text>}
        {!anchor&&!draft&&choices.map(code=><Button key={code} secondary onPress={()=>change({symbol:code})}>{code+' 선택'}</Button>)}
      </View>
    </Box>
    {result&&<Box title={result.reply.day+' · '+(result.reply.market==='KR'?'국내':'미국')+(result.reply.preview?' · 미발행':' · 조회 결과')}>
      <Text style={s.note}>{when(result.reply.asOf)} · {result.reply.search} · {result.reply.model??'서버 직접 확인'}</Text>
      {!!result.reply.warning&&<Text style={s.warn}>{result.reply.warning}</Text>}
      {result.reply.claims.map(c=><View style={s.card} key={c.id}>
        <Text style={c.group==='limit'?s.warn:s.accent}>{groups[c.group]}</Text>
        <Text style={s.body}>{c.text}</Text>
        <View style={s.row}>{c.factIds.map(id=>
          <Button key={id} selected={detail?.id===id} secondary={detail?.id!==id} disabled={busy}
            onPress={()=>void run(id)}>{detail?.id===id?'근거 닫기':'근거 '+id.slice(1)}</Button>)}</View>
        {detail&&c.factIds.includes(detail.id)&&<View style={s.detail}>
          <Text style={s.title}>{detail.label+' · '+detail.value+' '+detail.unit}</Text>
          <Text style={s.note}>{when(detail.knownAt)}{detail.revision?' · '+detail.revision+'판':''}</Text>
          <Text style={s.body}>{detail.path.join('  →  ')}</Text>
          {!!detail.locator&&<Text style={s.note}>원천 위치 · {detail.locator}</Text>}
          {!!detail.excerpt&&<Text style={s.body}>{detail.excerpt}</Text>}
          {!!articleLink(detail.url)&&<Button secondary disabled={busy} onPress={()=>void run(detail.id,true)}>SBH News 원문 열기</Button>}
        </View>}
      </View>)}
    </Box>}
  </View>;
}
const s=StyleSheet.create({
  row:{flexDirection:'row',alignItems:'center',gap:8,flexWrap:'wrap'},
  stack:{gap:12},field:{flex:1,minWidth:176,gap:4},
  input:{borderColor:theme.fieldBorder,borderWidth:1,borderRadius:6,backgroundColor:theme.field,paddingHorizontal:10,paddingVertical:8,color:theme.text,fontSize:14},
  question:{minHeight:68,textAlignVertical:'top'},body:{color:theme.text,fontSize:14,lineHeight:21},
  title:{fontSize:15,fontWeight:'600',color:theme.text},accent:{fontWeight:'600',color:theme.mint},
  note:{color:theme.muted,lineHeight:19,flexShrink:1},warn:{color:theme.focus,lineHeight:20,flexShrink:1},
  card:{backgroundColor:theme.panel2,borderRadius:8,padding:13,gap:9},
  detail:{padding:10,borderLeftWidth:2,borderLeftColor:theme.mint,backgroundColor:theme.field,gap:5}
});
