import { theme } from "./theme";
import {useApprovalReady,approvalWait} from "./ApprovalGate";
import React,{useCallback,useEffect,useRef,useState} from "react";
import {Image,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {useDeskViewport} from "./DeskViewport";
import {planeDisabled,planeEnabled} from "./icons";
import {request,type Answer,type Session,HttpError} from "./connection";
import {Button} from "./controls";
import {ArchiveMarkdown} from "./ArchiveView";
import {LineageBox} from "./Lineage";
import {refsIn} from "./lineage-text";

// 보내기 종이비행기는 PNG로 굽는다(scripts/icons.mjs): Windows가 SVG data URL의 투명한 곳에 남은 화면을 비춘다.
const enabledPlane=planeEnabled,disabledPlane=planeDisabled;

type Thread={id:string;title:string};
type ActionItem={id:number;title:string;description:string;state:string;result?:string;orderStatus?:string;reportId?:string;
  currency?:"KRW"|"USD";amount?:number};
type Action={id:string;title:string;description:string;status:string;confirmLabel:string;expiresAt:string;result?:string;
  stopControl?:"halt"|"pause";
  items?:ActionItem[];orderStatus?:string;reportId?:string;
  /** Live account orders: the owner's password goes in this card, once, and the order is sent right away. */
  passwordRequired?:boolean};
type Turn=Answer & {id:string; requestId:string; question:string; status:string; action?:Action};
type Detail=Thread & {items:Turn[];next:string|null};
const statusText:Record<string,string>={pending:"확인 대기",processing:"처리 중",done:"처리 완료",cancelled:"거부",
  failed:"실패",expired:"만료",invalid:"조건 확인 필요",approved:"승인",skipped:"제외"};
const openStatuses=["open","partial","unknown","sending","uncertain"];
const watches=(a?:Action)=>a && (["processing","pending"].includes(a.status) ||
  openStatuses.includes(a.orderStatus||"") || a.items?.some(i=>openStatuses.includes(i.orderStatus||"")));
function newKey() {
  // Correlates retries from this client; server authentication is independent.
  return "turn-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2)+"-"+Math.random().toString(36).slice(2);
}
const hint="보유 종목을 물어보거나 “SK하이닉스 1주만 매수해봐”, “국내 후보 수를 10개로 변경해줘”, “자동매매 일시중지”처럼 요청하세요. 변경 사항은 대화에서 승인한 후 적용됩니다.";
const message=(e:unknown)=>e instanceof Error?e.message:"대화를 확인할 수 없습니다.";
const stamp=(v:string)=>new Date(v).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})+" KST";

function CitationPanel({session,id}:{session:Session;id:string}){
  const [open,setOpen]=useState(false),[data,setData]=useState<{then:string[],now:string[]}|null>(null);
  const [latest,setLatest]=useState(false),[error,setError]=useState("");
  async function toggle(){
    setOpen(!open);
    if(open||data)return;
    setError("");
    try {setData(await request<{then:string[],now:string[]}>(session.base,"/api/ai/quality/checks/"+id,session.token));}
    catch(e){setError(message(e));}
  }
  return <View>
    <Button secondary selected={open} onPress={()=>void toggle()}>{open?"근거 접기":"근거 보기"}</Button>
    {open && <View style={s.opened}>
      <Text selectable style={s.meta}>{error || data?.then.join("\n") || "자료 확인 중…"}</Text>
      {!!data?.now.length && <Button secondary selected={latest} onPress={()=>setLatest(!latest)}>현재 저장된 같은 날짜의 종가와 비교</Button>}
      {latest && <Text selectable style={s.meta}>{data?.now.join("\n")}</Text>}
    </View>}
  </View>;
}

/** compact: the floating AX panel (no thread list, newest thread). context: what is on screen, sent with each question. */
export function ChatView({session,owner,onOpenReport,compact=false,context}:{session:Session;owner:boolean;onOpenReport:(id:string)=>void;
  compact?:boolean;context?:()=>Record<string,string>|undefined}) {
  const ready=useApprovalReady();
  const [selected,setSelected]=useState<Record<string,number[]>>({});
  const [passwords,setPasswords]=useState<Record<string,string>>({});
  const [threads,setThreads]=useState<Thread[]>([]),[listNext,setListNext]=useState<string|null>(null);
  const [current,setCurrent]=useState(newKey),[turns,setTurns]=useState<Turn[]>([]),[next,setNext]=useState<string|null>(null);
  const [question,setQuestion]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
  const currentRef=useRef(current), init=useRef(false), mounted=useRef(true), lock=useRef(false);
  const navigation=useRef(0),listVersion=useRef(0),drafts=useRef(new Map<string,string>()),tickets=useRef(new Map<string,{q:string;id:string}>());
  const transcript=useRef<ScrollView>(null),atBottom=useRef(true),forceBottom=useRef(true);
  const {width}=useDeskViewport();
  // 답변 속 ref(order:O-017 등)를 누르면 그 답변 아래에 경위·기록을 펼친다(웹은 같은 버튼이 상세 창을 연다).
  const [opened,setOpened]=useState<{turn:string;ref:string}|null>(null);
  // 추천 질문(플레이북): 누르면 입력칸에 넣고, 보내기는 오너가 누른다.
  const [chips,setChips]=useState<{name:string;title:string;chip:string}[]>([]);
  useEffect(()=>{if(!owner)return;request<{playbooks:{name:string;title:string;chip:string}[]}>(session.base,"/api/semantic/playbooks",session.token)
    .then(r=>{if(mounted.current)setChips(r.playbooks);}).catch(()=>{});},[owner,session.base,session.token]);
  const read=useCallback(async(id:string,version:number,before?:string,passive=false)=>{
    if(!owner)return;
    const valid=()=>mounted.current && navigation.current===version && currentRef.current===id;
    if(!passive)setLoading(true);
    try {
      const detail=await request<Detail>(session.base,"/api/threads/"+id+(before?"?before="+before:""),session.token);
      if(!valid())return;
      const ids=new Set(detail.items.map(t=>t.id));
      setTurns(prior=>before ? [...detail.items,...prior.filter(t=>!ids.has(t.id))] :
        passive ? [...prior.filter(t=>!ids.has(t.id)),...detail.items] : detail.items);
      if(!passive)setNext(detail.next);
      return detail;
    } catch(e) {
      if(valid() && !(e instanceof HttpError && e.status===404))setError(message(e));
    } finally {if(valid() && !passive)setLoading(false);}
  },[owner,session]);
  const select=useCallback((id:string,existing:boolean)=>{
    if(lock.current)return;
    currentRef.current=id;const version=++navigation.current;
    setCurrent(id);setTurns([]);setNext(null);setQuestion(drafts.current.get(id) || "");
    setError("");setLoading(false);forceBottom.current=true;
    if(existing)void read(id,version);
  },[read]);
  const list=useCallback(async(before?:string)=>{
    if(!owner)return;
    const version=++listVersion.current;
    try {
      const r=await request<{items:Thread[];next:string|null}>(session.base,"/api/threads"+(before?"?before="+before:""),session.token);
      if(!mounted.current || version!==listVersion.current)return;
      setThreads(old=>before?[...old,...r.items.filter(t=>!old.some(o=>o.id===t.id))]:r.items);setListNext(r.next);
      if(!init.current) {init.current=true;if(r.items[0])select(r.items[0].id,true);}
    } catch(e){if(mounted.current && version===listVersion.current)setError(message(e));}
  },[owner,session,select]);
  useEffect(()=>{
    mounted.current=true;void list();
    return ()=>{mounted.current=false;navigation.current++;listVersion.current++;};
  },[list]);
  const pending=turns.some(t=>t.status==="pending"),watch=pending || turns.some(t=>watches(t.action));
  useEffect(()=>{
    if(!watch || !owner || busy || loading)return;
    const timer=setInterval(()=>void read(current,navigation.current,undefined,true),7000);
    return ()=>clearInterval(timer);
  },[watch,owner,busy,loading,read,current]);
  function edit(v:string){setQuestion(v);drafts.current.set(current,v);}
  async function send(){
    const q=question.trim();
    if(!q || lock.current || loading || pending)return;
    if(q==="[조회]"){setError("조회할 내용을 입력하세요.");return;}
    init.current=true;lock.current=true;setBusy(true);setError("");
    const thread=current,version=navigation.current,valid=()=>mounted.current && version===navigation.current;
    const old=tickets.current.get(thread),req=old?.q===q ? old.id : newKey();
    tickets.current.set(thread,{q,id:req});
    const local:Turn={id:req,requestId:req,question:q,answer:"",sources:[],status:"pending"};
    forceBottom.current=true;setTurns(prev=>[...prev,local]);edit("");
    try {
      const screen=context?.();
      const r=await request<Turn>(session.base,"/api/ax",session.token,screen?{question:q,threadId:thread,requestId:req,context:screen}:{question:q,threadId:thread,requestId:req});
      if(valid()){tickets.current.delete(thread);setTurns(prev=>prev.map(t=>t.id===req?r:t));forceBottom.current=true;}
    } catch(e) {
      if(valid()){setError(message(e));setTurns(prev=>prev.filter(t=>t.id!==req));edit(q);}
    } finally {
      if(valid()){
        if(owner){
          const result=await read(thread,version,undefined,true);
          if(valid() && result?.items.some(t=>t.requestId===req)){edit("");tickets.current.delete(thread);}
          void list();
        }
        if(valid()){lock.current=false;setBusy(false);}
      }
    }
  }
  async function act(id:string,operation:"confirm"|"cancel"){
    if(!owner || lock.current)return;
    const action=turns.find(t=>t.id===id)?.action;
    const stopping=action && action.id===id && action.status==="pending" && !action.items && !action.passwordRequired &&
      (action.stopControl==="halt" || action.stopControl==="pause");
    if(operation==="confirm"&&!stopping&&!ready){setError(approvalWait);return;}
    const password=passwords[id]??"";
    if(operation==="confirm" && action?.passwordRequired && !password){setError("실전 주문은 카드에 오너 비밀번호를 입력한 뒤 승인하세요.");return;}
    lock.current=true;setBusy(true);setError("");
    const ver=navigation.current;
    const forget=()=>setPasswords(old=>{const next={...old};delete next[id];return next;});
    try {
      const out=await request<{action:Action}>(session.base,"/api/chat-actions/"+id+"/"+operation,session.token,
        operation==="confirm" && action?.passwordRequired ? {selected:selected[id]??[],password} : {selected:selected[id]??[]});
      if(mounted.current && navigation.current===ver){
        setTurns(old=>old.map(t=>t.id===id?{...t,action:out.action}:t));
        setSelected(old=>{const next={...old};delete next[id];return next;});
      }
    } catch(e){if(mounted.current && navigation.current===ver)setError(message(e));}
    finally {forget();if(mounted.current && navigation.current===ver){await read(current,ver,undefined,true);lock.current=false;setBusy(false);}}
  }
  const sendDisabled=busy || loading || pending || !question.trim();
  return <View style={[s.layout,width<1050 && s.stacked,compact && s.compactLayout]}>
    {!compact && <View style={[s.sidebar,width<1050 && s.full]}>
      <Button secondary disabled={busy} onPress={()=>{init.current=true;select(newKey(),false);}}>새 대화</Button>
      <Text style={s.heading}>대화 목록</Text>
      <ScrollView style={{maxHeight:width<1050?110:300}} nestedScrollEnabled>
        {threads.map(t=><Pressable key={t.id} accessibilityRole="button" accessibilityState={{selected:t.id===current}}
          style={[s.item,t.id===current && s.active]} disabled={busy} onPress={()=>select(t.id,true)}>
          <Text numberOfLines={2} style={s.title}>{t.title}</Text></Pressable>)}
        {!owner && <Text style={s.meta}>합성 데모 대화는 이 화면에서만 유지됩니다.</Text>}
      </ScrollView>
      {listNext && <Button secondary disabled={busy} onPress={()=>void list(listNext)}>이전 대화 더 보기</Button>}
    </View>}
    <View style={[s.room,compact && s.compactRoom]}>
      <View style={s.roomHead}>
        <Text style={[s.heading,compact && s.compactHeading]} numberOfLines={1} accessibilityRole="header">{threads.find(t=>t.id===current)?.title || "새 대화"}</Text>
        {compact && <Button secondary disabled={busy} onPress={()=>{init.current=true;select(newKey(),false);}}>새 대화</Button>}
      </View>
      {!!next && <Button secondary disabled={busy || loading} onPress={()=>{forceBottom.current=false;void read(current,navigation.current,next);}}>이전 메시지 더 보기</Button>}
      <ScrollView ref={transcript} style={[s.transcript,compact && s.compactTranscript]} nestedScrollEnabled keyboardShouldPersistTaps="handled"
        onScroll={e=>{const v=e.nativeEvent;atBottom.current=v.contentOffset.y+v.layoutMeasurement.height>=v.contentSize.height-32;}}
        scrollEventThrottle={100} onContentSizeChange={()=>{if(forceBottom.current || atBottom.current){transcript.current?.scrollToEnd({animated:false});forceBottom.current=false;}}}>
        {!turns.length && <Text style={s.meta}>{loading?"메시지를 불러오는 중…":hint}</Text>}
        {turns.map((t,i)=><View key={t.id || i} style={s.turn}>
          <View style={s.user}><Text style={s.who}>나</Text><Text selectable style={s.body}>{t.question}</Text></View>
          <View style={s.reply}><Text style={s.who}>AX</Text>
            {t.status==="pending" || t.status==="interrupted"?<Text style={s.meta}>{t.status==="pending"?"답변을 작성하고 있습니다…":"이전 답변이 중단되었습니다."}</Text>:
              <ArchiveMarkdown blocks={t.blocks} fallback={t.answer}/>}
            {t.status==="failed" && <Text style={s.error}>답변 실패</Text>}
            {t.sources?.map(source=><Text key={source.id} selectable style={s.meta}>근거 · {source.label} · {source.id}</Text>)}
            {owner && t.status==="answered" && /^\d+$/.test(t.id) && !!t.sources?.length && <CitationPanel session={session} id={t.id}/>}
            {owner && refsIn(t.answer).length>0 && <View style={s.refs}>{refsIn(t.answer).slice(0,8).map(r=>
              <Button key={r} secondary selected={opened?.turn===t.id && opened.ref===r} onPress={()=>setOpened(o=>o?.turn===t.id && o.ref===r?null:{turn:t.id,ref:r})}>{r}</Button>)}</View>}
            {opened?.turn===t.id && <View style={s.opened}><LineageBox session={session} start={opened.ref}/></View>}
            {t.action && <ActionCard action={t.action} owner={owner} busy={busy} selected={selected[t.action.id]??[]}
              password={passwords[t.action.id]??""} onPassword={value=>{const id=t.action!.id;setPasswords(old=>({...old,[id]:value}));}}
              onToggle={item=>{
                const id=t.action!.id;
                setSelected(previous=>{
                  const ids=previous[id]??[];
                  return {...previous,[id]:ids.includes(item)?ids.filter(value=>value!==item):[...ids,item]};
                });
              }}
              onAction={operation=>void act(t.action!.id,operation)} onOpenReport={onOpenReport} />}
          </View>
        </View>)}
      </ScrollView>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {owner && chips.length>0 && <View style={s.refs} accessibilityLabel="추천 질문">{chips.map(c=>
        <Button key={c.name} secondary disabled={busy} onPress={()=>edit(c.chip)}>{c.title}</Button>)}</View>}
      <View style={s.composer}>
        {owner && <Button secondary disabled={busy} selected={question.startsWith("[조회]")} onPress={()=>{if(!question.startsWith("[조회]"))edit("[조회] "+question);}}>조회 전용</Button>}
        <TextInput accessibilityLabel="AX 메시지" editable={!busy} value={question} onChangeText={edit}
          style={s.input} placeholder="계좌에 대해 물어보세요" placeholderTextColor={theme.muted} multiline maxLength={3000}/>
        <Pressable accessibilityRole="button" accessibilityLabel="메시지 보내기" accessibilityState={{disabled:!!sendDisabled,busy}}
          disabled={!!sendDisabled} onPress={()=>void send()} onAccessibilityTap={sendDisabled ? undefined : ()=>void send()}
          style={({pressed})=>[s.send,sendDisabled && s.sendDisabled,pressed && s.sendPressed]}>
          <Image accessible={false} source={sendDisabled?disabledPlane:enabledPlane} style={s.plane}/>
        </Pressable>
      </View>
    </View>
  </View>;
}
function ActionCard({action,owner,busy,selected,password,onPassword,onToggle,onAction,onOpenReport}:{
  action:Action;owner:boolean;busy:boolean;selected:number[];password:string;onPassword:(value:string)=>void;onToggle:(item:number)=>void;
  onAction:(operation:"confirm"|"cancel")=>void;onOpenReport:(id:string)=>void;
}) {
  const pending=action.status==="pending";
  const totals=new Map<string,number>();
  for (const item of action.items??[]) if (selected.includes(item.id) && item.currency && item.amount!=null)
    totals.set(item.currency,(totals.get(item.currency)??0)+item.amount);
  return <View style={s.card}>
    <Text style={s.title}>{action.title}</Text><Text selectable style={s.body}>{action.description}</Text>
    {!action.orderStatus && <Text style={s.meta}>{statusText[action.status]??action.status}{pending?" · "+stamp(action.expiresAt)+"까지":""}</Text>}
    {action.result && <Text selectable style={s.body}>{action.result}</Text>}
    {action.reportId && <Button secondary onPress={()=>onOpenReport(action.reportId!)}>평가서 열기</Button>}
    {action.items?.map(item=><View style={s.card} key={item.id}>
      {pending && owner && item.state==="pending" ?
        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:selected.includes(item.id),disabled:busy}}
          disabled={busy} onPress={()=>onToggle(item.id)}><Text style={s.title}>{selected.includes(item.id)?"☑ ":"☐ "}{item.title}</Text></Pressable> :
        <Text style={s.title}>{item.title}</Text>}
      <Text selectable style={s.body}>{item.description}</Text>
      <Text style={s.meta}>{item.result??statusText[action.status==="expired"&&item.state==="pending"?"expired":item.state]}</Text>
      {item.reportId && <Button secondary onPress={()=>onOpenReport(item.reportId!)}>평가서 열기</Button>}
    </View>)}
    {pending && totals.size>0 && <Text style={s.meta}>선택 주문 예상 금액 · {[...totals].map(([unit,total])=>
      new Intl.NumberFormat("ko-KR",{maximumFractionDigits:8}).format(total)+" "+unit).join(" · ")}</Text>}
    {pending && owner && action.passwordRequired && <TextInput accessibilityLabel="실전 주문 오너 비밀번호" secureTextEntry
      value={password} onChangeText={onPassword} editable={!busy} placeholder="실전 주문 · 오너 비밀번호" placeholderTextColor={theme.muted} style={s.password}/>}
    {pending && owner && <View style={s.buttons}>
      <Button disabled={busy||!!action.items&&!selected.length} onPress={()=>onAction("confirm")}>{action.confirmLabel||"승인"}</Button>
      <Button secondary disabled={busy} onPress={()=>onAction("cancel")}>거부</Button>
    </View>}
  </View>;
}

const s=StyleSheet.create({
  refs:{flexDirection:"row",flexWrap:"wrap",gap:6,marginTop:4},
  opened:{marginTop:6,padding:8,borderWidth:1,borderColor:theme.border,borderRadius:8,backgroundColor:theme.panel},
  layout:{flexDirection:"row",gap:12},stacked:{flexDirection:"column"},full:{width:"100%"},
  compactLayout:{flex:1,flexDirection:"column"},compactRoom:{borderWidth:0,padding:0,backgroundColor:"transparent"},
  compactHeading:{fontSize:14,color:theme.muted,flex:1},compactTranscript:{flex:1,maxHeight:undefined},
  roomHead:{flexDirection:"row",alignItems:"center",gap:8},
  sidebar:{width:188,backgroundColor:theme.panel,borderWidth:1,borderColor:theme.border,padding:14,borderRadius:8,gap:8},
  room:{flex:1,minWidth:0,backgroundColor:theme.panel,borderWidth:1,borderColor:theme.border,padding:16,borderRadius:8,gap:9},
  heading:{color:theme.text,fontSize:18,fontWeight:"700"},item:{padding:8,borderRadius:5},active:{backgroundColor:theme.selected},
  title:{color:theme.text,fontWeight:"600"},meta:{color:theme.muted,lineHeight:18},who:{fontSize:12,color:theme.mint,fontWeight:"700"},
  transcript:{minHeight:125,maxHeight:395},turn:{marginBottom:13,gap:7},
  user:{alignSelf:"flex-end",maxWidth:"93%",padding:10,backgroundColor:theme.userMessage,borderRadius:7},
  reply:{alignSelf:"flex-start",maxWidth:"97%",padding:10,backgroundColor:theme.assistantMessage,borderRadius:7,gap:4},
  body:{fontSize:14,lineHeight:21,color:theme.text},error:{color:theme.danger},
  composer:{flexDirection:"row",alignItems:"flex-end",backgroundColor:theme.field,borderWidth:1,borderColor:theme.fieldBorder,borderRadius:14,padding:5,gap:6},
  input:{flex:1,minWidth:0,minHeight:40,maxHeight:124,color:theme.text,backgroundColor:theme.field,borderWidth:0,paddingHorizontal:9,paddingVertical:8},
  send:{alignItems:"center",justifyContent:"center",width:42,height:42,borderRadius:21,backgroundColor:"#77e5cc"},
  sendDisabled:{backgroundColor:"#2c4260"},sendPressed:{backgroundColor:"#a0f2df"},plane:{width:22,height:22},
  password:{color:theme.text,backgroundColor:theme.field,borderWidth:1,borderColor:theme.fieldBorder,borderRadius:5,paddingHorizontal:9,paddingVertical:7},
  card:{borderRadius:5,borderWidth:1,borderColor:theme.border,padding:10,gap:6},buttons:{flexDirection:"row",flexWrap:"wrap",gap:7},
});
