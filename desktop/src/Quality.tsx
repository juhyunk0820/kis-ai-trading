import React,{useState,useEffect,useRef} from "react";
import {View,Text,TextInput,StyleSheet} from "react-native";
import {Box,Button} from "./controls";
import {HttpError,request,type Session} from "./connection";
import {theme} from "./theme";
import {label,dollars,seconds,parseStudy,trial,budgetInput,scopes,type Scope,type QualityTab} from "./quality-text";
import {GraphComparison} from "./GraphRead";
import {Shadow} from "./Shadow";
import {Oversight} from "./Oversight";

type Metric={pass:number;total:number;firstPass:number;leaks:number;required:number;supported:number;p95:number|null;costUsd:number|null;calls:number;errors:number;missing:number};
type Attempt={id:string;arm:string;model?:string;resolvedModel?:string;question?:string;asOf?:string;pass:boolean;error?:string;errors:string[];
  corrected:boolean;denied:boolean;leaks:number;required:number;supported:number;inputHash:string;elapsedMs:number;costUsd:number|null;
  evidence?:{ref:string;observedAt:string;revision:number}[];excluded?:{ref:string;reason:string}[];
  claims?:{field?:string;key?:string;value:string;unit?:string;refs?:string[];ref?:string}[]};
type Run={id:string;scenario:string;createdAt:string;datasetRev:string;summary:{a?:Metric;b?:Metric;method?:string;models?:string[];eligible?:boolean;
  task?:string;assignmentRevision?:string;reviewBlocks?:string[];regressions?:string[];improvements?:string[]};attempts?:Attempt[]};
type Study={fingerprint:string;startedAt:string;eligiblePairs:number;meanHumanDifferenceMs:number|null;
  summary:{method:string;passed:number;completed:number;humanMs:number;modelMs:number;missing:number;corrections:number;hidden:number;modelFailures:number}[]};
type Runs={mode:string;runs:Run[];studies:Study[];questions:{id:string;question:string}[];checks:{id:string;at:string;task:string;issues:string[];corrected:boolean}[]};
type Assignment={task:string;model:string;revision:string;previousModel:string|null;issue:string|null;canRollback:boolean;failedAt:string|null;lastRevision:string|null;assigned:boolean};
type Assignments={assignments:Assignment[];history:{at:string;id:string;action:string;task:string;model:string;previousModel:string}[]};
type Grant={id:string;scope:Scope;status:string;models:string[];maxCalls:number;maxUsd:number;expiresAt:string;claimedAt:string|null};
type Recording={marker:string;revision:string;market:string;day:string;available:boolean;reason:string;changes?:{
  symbol:string;original:string;simulated:string;quantityBefore:number;quantityAfter:number;risk:string|null;originalRisk:string|null}[]};
type Budget={scope:string;role:string;limitUsd:number|null;revision:number;warnPct:number;policy:string;
  calls:number;spentUsd:number;reservedUsd:number;heldUsd:number;unknown:number};
type Budgets={day:string;roles:Budget[]};
type Jobs={enabled:boolean;revision:number;jobs:{id:string;kind:string;period:string;market:string;pass:number;stage:string;status:string;
  reason:string|null;canResume:boolean;canRecheck:boolean;updatedAt:string;nextAttempt:string|null;attempts:number;
  result:{title:string;lines:string[];revision:number;asOf:string}|null}[]};
type Control={busy:boolean;run:(fn:()=>Promise<void>)=>void;api:<T>(path:string,data?:unknown,method?:"DELETE"|"PUT")=>Promise<T>};
const uid=()=>"win-"+Date.now()+"-"+Math.random().toString(36).slice(2);
const at=(stamp?:string|null)=>stamp?new Date(stamp).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}):"—";
const s=StyleSheet.create({
  row:{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:8},
  stack:{gap:10},card:{gap:6,backgroundColor:theme.panel2,borderRadius:8,padding:12},
  half:{flexGrow:1,flexBasis:385},text:{color:theme.text,fontSize:14},muted:{color:theme.muted,fontSize:13},
  heading:{color:theme.text,fontWeight:"700",fontSize:15},ok:{color:theme.mint},warn:{color:theme.focus},
  error:{backgroundColor:theme.alert,padding:10,color:theme.danger},input:{backgroundColor:theme.field,color:theme.text,
    borderColor:theme.fieldBorder,borderWidth:1,borderRadius:6,padding:9,minWidth:140,fontSize:14},
});
function Field({name,value,set,multi=false}:{name:string;value:string;set:(v:string)=>void;multi?:boolean}){
  return <View style={{gap:4}}><Text style={s.muted}>{name}</Text><TextInput accessibilityLabel={name}
    multiline={multi} style={[s.input,multi?{height:95,textAlignVertical:"top"}:null]} value={value} onChangeText={set}/></View>;
}
function Confirm({title,note,act,busy,disabled=false}:{title:string;note:string;act:()=>void;busy:boolean;disabled?:boolean}){
  const [pending,set]=useState("");
  if(disabled||pending!==note)return <Button disabled={busy||disabled} secondary onPress={()=>set(note)}>{title}</Button>;
  return <View style={s.stack}><Text style={s.warn}>{note}</Text><View style={s.row}>
    <Button disabled={busy} onPress={()=>{set("");act();}}>{"확인 · "+title}</Button>
    <Button disabled={busy} secondary onPress={()=>set("")}>취소</Button></View></View>;
}

function StudyDetails({value}:{value:Study}){
  return <View style={s.stack}><Text style={s.heading}>{at(value.startedAt)} · 유효 {value.eligiblePairs}/3쌍</Text>
    {value.summary.map(r=><Text style={s.text} key={r.method}>{r.method==="manual"?"직접":"AX"} · 통과 {r.passed}/{r.completed} · 사람 {seconds(r.humanMs)} · 모델 {seconds(r.modelMs)} · 누락 {r.missing} · 정정 {r.corrections} · 이탈 {r.hidden} · 오류 {r.modelFailures}</Text>)}
    <Text style={s.muted}>유효 쌍의 평균 작업 시간 차이 (직접 − AX) · {seconds(value.meanHumanDifferenceMs)}</Text></View>;
}
function Studies({c,rows,reload}:{c:Control;rows:Study[];reload:()=>Promise<void>}){
  const [raw,set]=useState(""),[preview,show]=useState<{text:string;result:Study}|null>(null);
  const active=preview?.text===raw?preview.result:null;
  return <Box title="직접 측정 · #96"><Text style={s.muted}>직접 풀이와 AX를 각 3회 완료한 결과입니다. 파일은 검증에만 사용하고 집계만 보관합니다.</Text>
    <Field multi name="AX-human 결과 JSON" value={raw} set={v=>{set(v);show(null);}}/>
    <Button secondary disabled={!raw.trim()||c.busy} onPress={()=>c.run(async()=>show({text:raw,result:await c.api("studies/preview",{study:parseStudy(raw)})}))}>미리보기</Button>
    {active?<View style={s.card}><StudyDetails value={active}/>
      <Button disabled={c.busy} onPress={()=>c.run(async()=>{await c.api("studies",{study:parseStudy(raw)});set("");show(null);await reload();})}>집계 저장</Button>
    </View>:null}
    {rows.map(r=><View style={s.card} key={r.fingerprint}><StudyDetails value={r}/>
      <Confirm title="집계 삭제" note={at(r.startedAt)+" 측정 집계를 삭제합니다."} busy={c.busy}
        act={()=>c.run(async()=>{await c.api("studies/"+r.fingerprint,undefined,"DELETE");await reload();})}/></View>)}</Box>;
}

function Comparison({run,questions}:{run:Run;questions:Runs["questions"]}){
  const {summary:m,attempts=[]}=run;
  const ids=Array.from(new Set(attempts.map(a=>a.id)));
  const [id,set]=useState(m.regressions?.[0]??m.improvements?.[0]??ids[0]);
  const pair=attempts.filter(a=>a.id===id);
  return <Box title={label(run.scenario)+" · "+at(run.createdAt)}>
    <Text style={s.muted}>{m.method||"저장한 합성 응답의 처리 과정을 비교합니다. 실제 모델 정확도나 API 지연을 측정하지 않습니다."} · 자료 {run.datasetRev.slice(0,10)}</Text>
    <View style={s.row}>{[m.a,m.b].map((r,i)=>r?<View key={i} style={[s.half,s.card]}>
      <Text style={s.heading}>{(i?"B":"A")+" · "+(m.models?.[i]??(i?"개선":"기존"))} · 통과 {r.pass}/{r.total}</Text>
      <Text style={s.text}>첫 답 {r.firstPass} · 근거 {r.supported}/{r.required} · 누출 {r.leaks} · 오류 {r.errors} · 누락 {r.missing}</Text>
      <Text style={s.muted}>P95 {seconds(r.p95)} · 호출 {r.calls}회 · {dollars(r.costUsd)}</Text>
    </View>:null)}</View>
    <Text style={s.text}>개선 {m.improvements?.join(", ")||"없음"}  ·  악화 {m.regressions?.join(", ")||"없음"}</Text>
    {m.reviewBlocks?.length?<Text style={s.warn}>{m.reviewBlocks.join(" · ")}</Text>:null}
    <View style={s.row}>{ids.map(key=><Button selected={key===id} secondary={key!==id} key={key} onPress={()=>set(key)}>{key}</Button>)}</View>
    <Text style={s.heading}>{pair[0]?.question??questions.find(q=>q.id===id)?.question??id??"실행 자료 없음"}</Text>
    {pair.map(a=><View key={a.arm} style={s.card}>
      <Text style={a.pass&&!a.leaks?s.ok:s.warn}>{a.arm} · {a.pass&&!a.leaks?"통과":"검토 필요"} · {a.denied?"권한 거부":a.corrected?"정정됨":"원응답"} · 근거 {a.supported}/{a.required} · 누출 {a.leaks}</Text>
      <Text style={s.muted}>{a.resolvedModel??a.model??"합성"} · 입력 {a.inputHash.slice(0,10)} · 기준 {at(a.asOf)} · {seconds(a.elapsedMs)} · {dollars(a.costUsd)}</Text>
      {a.error||a.errors?.length?<Text style={s.warn}>{a.error||a.errors.join(" · ")}</Text>:null}
      <View style={s.row}><View style={s.half}><Text style={s.heading}>채택 · 제외 근거</Text>
        {a.evidence?.map((e,n)=><Text key={n} style={s.text}>{e.ref} · {e.revision}판 · {at(e.observedAt)}</Text>)}
        {a.excluded?.map((e,n)=><Text key={n} style={s.warn}>제외 {e.ref} · {e.reason}</Text>)}
        {!a.evidence?.length&&!a.excluded?.length?<Text style={s.muted}>별도 근거 목록 없음</Text>:null}
      </View><View style={s.half}><Text style={s.heading}>응답 항목 · 인용</Text>
        {!a.claims?.length?<Text style={s.muted}>표시할 항목 없음</Text>:null}
        {a.claims?.map((claim,n)=><Text key={n} style={s.text}>{claim.key??claim.field} · {claim.value} {claim.unit??""} · {claim.refs?.join(", ")??claim.ref}</Text>)}
      </View></View>
    </View>)}</Box>;
}

function Models({c,grants,state,reload,run,open,enabled}:{c:Control;grants:Grant[];state:Assignments;reload:()=>Promise<void>;run:Run|null;open:(r:Run)=>void;enabled:boolean}){
  const [scope,pick]=useState<Scope>("ax"),[model,setModel]=useState(""),[cap,setCap]=useState("");
  const current=state.assignments.find(a=>a.task===scopes[scope].task)?.model??"";
  const plan=trial(scope,current,model,cap);
  const change=(a:Assignment,promote:boolean)=>c.run(async()=>{
    await c.api("assignments",{task:a.task,revision:a.revision,action:promote?"promote":"rollback",
      confirm:promote?"모델 적용":"이전 버전 복구",requestKey:uid(),runId:promote?run?.id:undefined});
    await reload();
  });
  return <>
    <Box title="현재 모델 · 업무별 적용">
      <Text style={s.muted}>AX 조회와 포트폴리오 평가서에만 적용합니다. 주문 카드·장전 판단에는 영향이 없습니다. 적용 후 시작하는 작업부터 새 모델을 사용합니다.</Text>
      {state.assignments.map(a=>{
        const m=run?.summary;
        const eligible=enabled&&run&&Date.now()-Date.parse(run.createdAt)<=86400000&&m?.eligible&&m.task===a.task&&m.assignmentRevision===a.revision&&m.models?.[0]===a.model&&!!m.models[1];
        return <View style={s.card} key={a.task}><Text style={s.heading}>{label(a.task)} · {a.model||"미등록"} · {a.assigned?"별도 지정":"역할 설정"}</Text>
          <Text style={s.muted}>현재 판 {a.revision.slice(0,10)} · 직전 {a.previousModel||"없음"} {a.lastRevision?.slice(0,10)}</Text>
          {a.issue?<Text style={s.warn}>{a.issue} {a.failedAt?at(a.failedAt):""}</Text>:null}
          {a.canRollback?<Confirm busy={c.busy} disabled={!enabled} title="이전 버전 복구"
            note={label(a.task)+" · "+a.model+" → "+a.previousModel+"로 복구합니다. 완료한 작업은 유지합니다."} act={()=>change(a,false)}/>:null}
          {eligible?<Confirm key={run?.id} busy={c.busy} title="모델 적용" act={()=>change(a,true)}
            note={label(a.task)+" · "+a.model+" → "+m?.models?.[1]+" · 비교 비용 "+dollars(m?.b?.costUsd)+" · 복구 대상 "+a.model}/>:null}
        </View>;
      })}
      <Text style={s.muted}>24시간 내 검증된 비교를 선택하면 적용할 수 있습니다. 단가나 현재 설정이 바뀌면 다시 비교하세요.</Text>
      {state.history.slice(0,6).map(h=><Text style={s.text} key={h.id}>{at(h.at)} · {label(h.task)} {label(h.action)} · {h.previousModel||"기본"} → {h.model||"기본"}</Text>)}
    </Box>
    <Box title="유료 합성 시험 · 승인 후 별도 실행">
      <Text style={s.muted}>합성 자료만 사용합니다. 모델의 정확한 단가와 비용 상한이 필요합니다. 승인 후 한 시간 동안 한 번 실행할 수 있습니다.</Text>
      <View style={s.row}>{(Object.keys(scopes) as Scope[]).map(k=><Button key={k} secondary={k!==scope} selected={scope===k} onPress={()=>pick(k)}>{scopes[k].name}</Button>)}</View>
      <Text style={s.text}>{scope==="smoke"?"단일 호출 · 적용 대상 제외":"현재 모델 "+(current||"미등록")} · 최대 {scopes[scope].calls}회</Text>
      <View style={s.row}><Field name="시험 모델 ID" value={model} set={setModel}/><Field name="시험 총 상한 (USD)" value={cap} set={setCap}/></View>
      <Confirm disabled={!enabled||!plan} busy={c.busy} title="유료 합성 시험 승인"
        note={scopes[scope].name+" · "+plan?.models.join(" / ")+" · 최대 "+plan?.maxCalls+"회 · "+dollars(plan?.maxUsd)}
        act={()=>c.run(async()=>{await c.api("grants",{...plan,requestKey:uid(),confirm:"유료 합성 시험 승인"});setCap("");await reload();})}/>
      {grants.map(g=><View style={s.card} key={g.id}>
        <Text style={s.heading}>{scopes[g.scope]?.name??g.scope} · {g.models.join(" / ")} · {g.claimedAt&&g.status==="approved"?"실행 요청됨":label(g.status)}</Text>
        <Text style={s.muted}>{g.maxCalls}회 이내 · {dollars(g.maxUsd)} · 만료 {at(g.expiresAt)}</Text>
        {g.status==="approved"?<>
          {!g.claimedAt&&scopes[g.scope]?<Confirm disabled={!enabled} title="승인한 시험 실행" busy={c.busy}
            note={"지금 "+g.models.join(" / ")+"에 합성 질문을 전송합니다. 최대 "+g.maxCalls+"회 · "+dollars(g.maxUsd)+" 비용이 발생합니다."}
            act={()=>c.run(async()=>{try{open(await c.api<Run>("grants/"+g.id+"/run",{confirm:"승인한 시험 실행"}));}finally{await reload();}})}/>:null}
          <Confirm title="승인 취소" note="이후 호출을 취소합니다. 이미 전송한 요청에는 요금이 발생할 수 있습니다."
            busy={c.busy} act={()=>c.run(async()=>{await c.api("grants/"+g.id,undefined,"DELETE");await reload();})}/>
        </>:null}
      </View>)}
    </Box>
  </>;
}

function BudgetRow({b,c,update}:{b:Budget;c:Control;update:(x:Budgets)=>void}){
  const [limit,set]=useState(b.limitUsd==null?"":b.limitUsd.toFixed(10).replace(/\.?0+$/,""));
  const [pct,setPct]=useState(String(b.warnPct)),[block,toggle]=useState(b.policy==="block");
  const exp=b.scope==="experiment";
  const plan=budgetInput(limit,pct,block,exp);
  return <View style={s.card}>
    <Text style={s.heading}>{label(b.role)} · {b.calls}회 · {b.limitUsd==null?"일 한도 없음":dollars(b.limitUsd)+" / 일"}</Text>
    <Text style={s.text}>사용 {dollars(b.spentUsd)} · 예약 {dollars(b.reservedUsd)} · 미확정 {dollars(b.heldUsd)} · 확인 필요 {b.unknown}건</Text>
    <View style={s.row}><Field name="일 한도 (USD)" value={limit} set={set}/><Field name="경고 비율 (%)" value={pct} set={setPct}/>
      {!exp?<Button secondary={block} selected={!block} onPress={()=>toggle(false)}>경고만</Button>:null}
      <Button secondary={!block} selected={block} onPress={()=>toggle(true)}>초과 차단</Button></View>
    <Confirm title="정책 저장" busy={c.busy} disabled={!plan}
      note={label(b.role)+" · "+(limit?dollars(Number(limit))+" · "+pct+"% 경고":"일 한도 해제")+
        (block?" · 한도 초과 또는 비용 미확정 시 "+(exp?"시험":"운영 중인 AI 작업")+"이 중단될 수 있습니다.":" · 호출은 유지합니다.")}
      act={()=>c.run(async()=>update(await c.api("budgets/"+b.role,{...plan,scope:b.scope,expectedRevision:b.revision},"PUT")))}/>
  </View>;
}
function JobPanel({c,state,update}:{c:Control;state:Jobs;update:(j:Jobs)=>void}){
  const send=(payload:unknown)=>c.run(async()=>update(await c.api("jobs",payload)));
  return <Box title={"자동 점검 · "+(state.enabled?"가동 중":"일시정지")}>
    <Text style={s.muted}>장 마감과 주간 점검 이력을 표시합니다. 주문·보고서 발행 설정은 유지됩니다.</Text>
    <Confirm busy={c.busy} title={state.enabled?"자동 점검 정지":"자동 점검 시작"}
      note={state.enabled?"새 점검 예약을 중단합니다.":"점검 예약을 시작합니다. 직접 정지한 기간은 소급하지 않습니다."}
      act={()=>send({action:"schedule",enabled:!state.enabled,expectedRevision:state.revision})}/>
    {!state.jobs.length?<Text style={s.muted}>등록된 점검이 없습니다.</Text>:null}
    {state.jobs.map(j=><View style={s.card} key={j.id}>
      <Text style={s.heading}>{j.period} · {j.kind==="weekly"?"주간":j.market+" 마감"} · {j.pass}차 · {label(j.status)}</Text>
      <Text style={s.muted}>{label(j.stage)} · 시도 {j.attempts}회 · {at(j.updatedAt)}{j.nextAttempt?" · 다음 시도 "+at(j.nextAttempt):""}</Text>
      {j.reason?<Text style={s.warn}>{j.reason}</Text>:null}
      {j.result?<><Text style={s.heading}>{j.result.title} · {j.result.revision}판 · {at(j.result.asOf)}</Text>
        {j.result.lines.map((l,i)=><Text style={s.text} key={i}>{l}</Text>)}</>:null}
      {j.canResume?<Button disabled={!state.enabled||c.busy} onPress={()=>send({id:j.id,action:"resume"})}>이 단계부터 재개</Button>:null}
      {j.canRecheck?<Button disabled={!state.enabled||c.busy} secondary onPress={()=>send({id:j.id,action:"recheck"})}>재확인</Button>:null}
    </View>)}
  </Box>;
}

export function Quality({session,tab,onExpired}:{session:Session;tab:QualityTab;onExpired:()=>void}){
  const [runs,setRuns]=useState<Runs|null>(null),[detail,open]=useState<Run|null>(null);
  const [state,setState]=useState<Assignments|null>(null),[grants,setGrants]=useState<Grant[]>([]);
  const [replays,setReplays]=useState<Recording[]>([]),[record,setRecord]=useState<Recording|null>(null);
  const [jobs,setJobs]=useState<Jobs|null>(null),[budgets,setBudgets]=useState<Budgets|null>(null);
  const [experiment,choose]=useState(false),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const guard=useRef(false),generation=useRef(0);
  const api:Control["api"]=(path,data,method)=>request(session.base,"/api/ai/quality/"+path,session.token,data,method);
  const compare=tab==="compare";
  async function reload(){
    const mine=generation.current;
    if(tab==="jobs"){const j=await api<Jobs>("jobs");if(mine===generation.current)setJobs(j);return;}
    if(tab==="budgets"){const b=await api<Budgets>("budgets");if(mine===generation.current)setBudgets(b);return;}
    const [r,a,g,p]=await Promise.all([api<Runs>("runs"),compare?api<Assignments>("assignments"):null,
      compare?api<Grant[]>("grants"):[],compare?api<Recording[]>("replay"):[]]);
    if(mine!==generation.current)return;
    setRuns(r);setState(a);setGrants(g);setReplays(p);
    setRecord(prev=>p.some(x=>x.marker===prev?.marker&&x.revision===prev.revision)?prev:null);
  }
  const run:Control["run"]=async fn=>{
    if(guard.current)return;
    const mine=generation.current;
    guard.current=true;setBusy(true);setError("");
    try{await fn();}
    catch(e){
      if(mine!==generation.current)return;
      if(e instanceof HttpError&&e.status===401)onExpired();
      else setError(e instanceof Error?e.message:"조회에 실패했습니다.");
    }finally{if(mine===generation.current){guard.current=false;setBusy(false);}}
  };
  useEffect(()=>{
    run(reload);
    return ()=>{generation.current++;guard.current=false;};
  },[session.base,session.token,tab]);
  const c:Control={api,run,busy};
  const simulate=(kind:string)=>run(async()=>{open(await api("runs",{kind,requestKey:uid()}));await reload();});
  return <View style={s.stack}>
    <View style={s.row}><Button secondary disabled={busy} onPress={()=>run(reload)}>새로고침</Button>
      <Text style={s.muted}>{busy?"처리 중 · 실행 중인 요청은 다시 보내지 마세요.":"한국 시간 기준 · 오너 전용"}</Text></View>
    {error?<Text accessibilityRole="alert" style={s.error}>{error}</Text>:null}
    {tab==="quality"&&<GraphComparison session={session} onExpired={onExpired}/>}
    {runs?<><Box title="비교 기록">
      <Text style={s.muted}>합성 응답으로 조회·검증 로직을 검사합니다. 모델 호출과 주문은 없습니다.</Text>
      <View style={s.row}><Button disabled={busy} onPress={()=>simulate("simulation")}>AX 30문항 합성 비교</Button>
        <Button secondary disabled={busy} onPress={()=>simulate("reports")}>보고서 6문항 합성 비교</Button></View>
      <View style={s.row}>{runs.runs.map(r=><Button key={r.id} selected={r.id===detail?.id} secondary={r.id!==detail?.id}
        disabled={busy} onPress={()=>run(async()=>open(await api<Run>("runs/"+r.id)))}>{label(r.scenario)+" · "+at(r.createdAt)}</Button>)}</View>
    </Box>
    {detail?<Comparison key={detail.id} run={detail} questions={runs.questions}/>:null}
    {!compare?<><Studies c={c} rows={runs.studies} reload={reload}/>
      <Box title="최근 답변 검사">
        {!runs.checks.length?<Text style={s.muted}>검사 기록이 없습니다.</Text>:null}
        {runs.checks.map(r=><Text style={s.text} key={r.id}>{at(r.at)} · {label(r.task)} · {r.corrected?"정정":"원응답"} · {r.issues.join(" · ")||"이상 없음"}</Text>)}
      </Box></>:null}
    {compare&&state?<><Models c={c} enabled={runs.mode==="paper"} state={state} grants={grants} reload={reload} run={detail} open={open}/>
      <Box title="장전 판단 재생">
        <Text style={s.muted}>보유 시 매도 · 미보유 시 매수 1주 가정으로 과거 입력만 비교합니다. 모델 호출·주문·손익 추정은 없습니다.</Text>
        {!replays.length?<Text style={s.muted}>저장된 장전 기록이 없습니다.</Text>:null}
        {replays.map(r=><View key={r.marker} style={s.card}><View style={s.row}>
          <Button disabled={busy||!r.available} secondary={record?.marker!==r.marker}
            onPress={()=>run(async()=>setRecord(await api("replay",{marker:r.marker,revision:r.revision})))}>{r.market+" · "+r.day}</Button>
          <Text style={s.muted}>{r.reason}</Text></View>
          {record?.marker===r.marker?record.changes?.map(x=><Text key={x.symbol} style={s.text}>{x.symbol} · {label(x.original)} {x.quantityBefore}주 → {label(x.simulated)} {x.quantityAfter}주 · {x.originalRisk||"—"} → {x.risk||"—"}</Text>):null}
        </View>)}
      </Box>
      {runs.mode!=="live"&&<Shadow session={session} onExpired={onExpired}/>}</>:null}
    </>:null}
    {tab==="jobs"&&<Oversight session={session} onExpired={onExpired}/>}
    {jobs?<JobPanel c={c} state={jobs} update={setJobs}/>:null}
    {budgets?<Box title={"일별 AI 비용 · "+budgets.day}>
      <View style={s.row}><Button selected={!experiment} secondary={experiment} onPress={()=>choose(false)}>운영</Button>
        <Button selected={experiment} secondary={!experiment} onPress={()=>choose(true)}>실험</Button></View>
      <Text style={s.muted}>서울 자정에 새로 집계하며 이전 날짜 미확정액도 포함합니다. 한도를 설정하기 전의 운영 사용량은 개요에서 확인하세요. 한도를 비우면 일 한도가 해제됩니다. 실험은 별도 승인 상한을 적용합니다.</Text>
      {budgets.roles.filter(r=>r.scope===(experiment?"experiment":"operation")).map(b=>
        <BudgetRow key={b.role+b.scope+b.revision} b={b} c={c} update={setBudgets}/>)}
    </Box>:null}
  </View>;
}
