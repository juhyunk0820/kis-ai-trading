import React, {useCallback, useEffect, useRef, useState} from "react";
import {
  ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, TextInput,
  TurboModuleRegistry, View, type TurboModule,
} from "react-native";
import {defaultServerAddress, HttpError} from "./connection";
import {
  DesktopIdentity, addressName, profileAddress, validId,
  type IdentityBridge, type OwnerSession, type ServerInfo,
} from "./desktop-identity";
import {Box, Button} from "./controls";
import {theme} from "./theme";

const bridge=TurboModuleRegistry.get<IdentityBridge & TurboModule>("TradingDeskIdentity");
const identity=bridge && new DesktopIdentity(bridge);
const modeNames={paper:"KIS 모의계좌",fixture:"개발용 합성 계좌",live:"실전 계좌"};
const errorText=(e:unknown)=>e instanceof Error ? e.message : "로그인 상태를 확인할 수 없습니다.";
type Exit=(message?:string)=>void;
type SignOut=(message?:string,nextId?:string)=>void;
type RenderDesk=(session:OwnerSession,expired:Exit,signOut:SignOut)=>React.ReactNode;

function Check({label,value,onChange}:{label:string;value:boolean;onChange:(next:boolean)=>void}) {
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{checked:value}}
    onPress={()=>onChange(!value)} style={s.option}>
    <View style={[s.check,value&&s.checked]}><Text style={s.tick}>{value?"✓":""}</Text></View>
    <Text style={[s.body,s.shrink]}>{label}</Text>
  </Pressable>;
}

export function DesktopLogin({children}:{children:RenderDesk}){
  if(!identity)return <View style={s.root}><Text style={s.error}>Windows 로그인 모듈을 불러올 수 없습니다. 앱 설치 상태를 확인하세요.</Text></View>;
  return <OwnerGate client={identity}>{children}</OwnerGate>;
}

function OwnerGate({client,children}:{client:DesktopIdentity;children:RenderDesk}) {
  const [session,setSession]=useState<OwnerSession>();
  const current=useRef<OwnerSession|undefined>(undefined);
  const started=useRef(0);
  const [address,setAddress]=useState(defaultServerAddress);
  const [info,setInfo]=useState<ServerInfo>();
  const [loginId,setLoginId]=useState("");
  const [password,setPassword]=useState("");
  const [remember,setRemember]=useState(false);
  const [settings,setSettings]=useState(false);
  const [draft,setDraft]=useState("");
  const [trusted,setTrusted]=useState(false);
  const [resumeOffered,setResumeOffered]=useState(false);
  const [busy,setBusy]=useState("홈 서버를 확인하고 있습니다");
  const [notice,setNotice]=useState("");
  const pending=useRef(false);
  const passwordBox=useRef<TextInput>(null);

  const run=useCallback(async(label:string,task:()=>Promise<void>)=>{
    if(pending.current)return;
    pending.current=true;
    setBusy(label); setNotice(""); setPassword("");
    try{await task();}
    catch(e){setNotice(errorText(e));}
    finally{pending.current=false;setBusy("");}
  },[]);

  const enter=useCallback((next:OwnerSession)=>{
    current.current=next;
    started.current=Date.now();
    setRemember(false);setResumeOffered(false);setSettings(false);
    setSession(next);
  },[]);

  const restore=useCallback(async()=>{
    const saved=client.profile();
    const origin=saved?.base??defaultServerAddress;
    setAddress(origin);
    setLoginId(saved?.loginId??"");
    setInfo(undefined);
    try{
      if(client.canResume()){
        const next=await client.resume();
        if(next){enter(next);return;}
      }
      setInfo(await client.inspect(origin));
    }catch(e){
      if(e instanceof HttpError && !client.canResume())setInfo(await client.inspect(origin));
      throw e;
    }finally{setResumeOffered(client.canResume());}
  },[client,enter]);

  const retry=useCallback(()=>void run("이 기기의 로그인 상태를 확인하고 있습니다",restore),[run,restore]);
  useEffect(()=>{retry();},[retry]);

  // Ignore a late failure from a previous dashboard. Only reauthenticate
  // the session. Never replay the operation that produced the 401.
  const leave=useCallback((resume:boolean,message?:string,nextId?:string)=>{
    if(!session || session!==current.current)return;
    current.current=undefined;setSession(undefined);setResumeOffered(false);
    void run(resume?"로그인 상태를 확인하고 있습니다":"로그아웃하고 있습니다",async()=>{
      if(resume && Date.now()-started.current>10000 && !message?.includes("접근 권한") && client.canResume()){
        await restore();
        return;
      }
      if(nextId)setLoginId(nextId);
      try{await client.signOut(session,nextId);setNotice(message??"");}
      catch{setNotice("서버에서 로그아웃을 확인하지 못했습니다. 웹의 Windows 로그인 관리에서 기기를 확인하세요.");}
    });
  },[client,restore,run,session]);
  const expired=useCallback<Exit>((message)=>leave(true,message??"세션이 만료되었습니다. 다시 로그인하세요."),[leave]);
  const signOut=useCallback<SignOut>((message,nextId)=>leave(false,message,nextId),[leave]);

  useEffect(()=>{
    if(!session?.expiresAt)return;
    const deadline=session.expiresAt;
    const timer=setTimeout(()=>expired(),Math.max(0,deadline-Date.now()));
    // Native timers can pause while the PC is asleep.
    const activation=AppState.addEventListener("change",state=>{
      if(state==="active" && Date.now()>=deadline)expired();
    });
    return ()=>{clearTimeout(timer);activation.remove();};
  },[expired,session]);

  if(session)return children(session,expired,signOut);
  const target=addressName(address);
  const canLogin=!!info?.loginIdConfigured && validId(loginId) && !!password;
  function submit(){
    if(!info || !canLogin)return;
    void run("로그인하고 있습니다",async()=>enter(await client.login(address,info.mode,loginId,password,remember)));
  }
  function connect(){
    void run("연결 주소와 계좌 환경을 확인하고 있습니다",async()=>{
      const base=profileAddress(draft);
      if(base!==defaultServerAddress&&!trusted)throw Error("신뢰하는 홈 서버 주소인지 확인하세요.");
      const checked=await client.inspect(base);
      const saved=client.profile();
      setLoginId(saved?.base===base && saved.mode===checked.mode ? saved.loginId:"");
      setAddress(base); setInfo(checked); setRemember(false); setSettings(false);
    });
  }
  function toggleSettings(){
    setPassword("");setTrusted(false);setDraft(address);
    setNotice("");setSettings(!settings);
  }

  return <View style={s.root}>
    <View style={s.bar}>
      <View style={s.line}><Text style={s.logo}>↗</Text><Text style={s.brand}>KIS AI Trading</Text></View>
      {info && <Text style={[s.tag,info.mode==="live"&&s.live]}>●  {modeNames[info.mode]}</Text>}
    </View>
    <ScrollView style={s.scroll} contentContainerStyle={s.center} keyboardShouldPersistTaps="handled">
      <View style={s.card}>
        {busy?<View style={s.wait}>
          <ActivityIndicator color={theme.mint} size="large"/>
          <Text accessibilityRole="header" style={s.body}>{busy}</Text>
        </View>:settings?<React.Fragment>
          <Text accessibilityRole="header" style={s.title}>연결 설정</Text>
          <Text style={s.note}>홈 서버 PC에서는 기본 주소를 사용하세요. 다른 PC에서는 사설망의 HTTPS 주소를 입력하세요.</Text>
          <Text style={s.label}>홈 서버 주소</Text>
          <TextInput value={draft} accessibilityLabel="홈 서버 주소" style={s.input} autoCapitalize="none" autoCorrect={false}
            maxLength={320} onChangeText={value=>{setDraft(value);setTrusted(false);setNotice("");}}/>
          {draft!==defaultServerAddress&&<>
            <Button secondary onPress={()=>{setDraft(defaultServerAddress);setTrusted(false);}}>이 PC 기본 주소</Button>
            <Check label="내가 관리하는 신뢰할 수 있는 홈 서버입니다" value={trusted} onChange={setTrusted}/>
          </>}
          <Text style={s.note}>로그인에 성공하면 이 컴퓨터에서 사용할 주소와 아이디가 저장됩니다.</Text>
          <View style={s.line}>
            <Button onPress={connect} disabled={!draft||(draft!==defaultServerAddress&&!trusted)}>연결 확인</Button>
            <Button onPress={toggleSettings} secondary>취소</Button>
          </View>
        </React.Fragment>:resumeOffered?<React.Fragment>
          <Text accessibilityRole="header" style={s.title}>자동 로그인 대기</Text>
          <Text style={s.note}>{target}에 연결되면 다시 시도하세요.</Text>
          <View style={s.line}>
            <Button onPress={retry}>다시 시도</Button>
            <Button secondary onPress={()=>void run("자동 로그인을 해제하고 있습니다",async()=>{
              try{await client.signOut();}
              finally{setResumeOffered(client.canResume());}
            })}>자동 로그인 해제</Button>
          </View>
        </React.Fragment>:<>
          <View style={s.intro}>
            <Text accessibilityRole="header" style={s.title}>로그인</Text>
            <Text style={s.note}>{target}에 연결합니다.</Text>
          </View>
          {info?.loginIdConfigured?<>
            <View style={s.field}>
              <Text style={s.label}>아이디</Text>
              <TextInput style={s.input} accessibilityLabel="아이디" value={loginId} maxLength={32}
                autoCorrect={false} autoCapitalize="none" placeholder="등록한 아이디" placeholderTextColor={theme.muted}
                onChangeText={value=>{setLoginId(value);setPassword("");setNotice("");}}
                onSubmitEditing={()=>passwordBox.current?.focus()}/>
            </View>
            <View style={s.field}>
              <Text style={s.label}>비밀번호</Text>
              <TextInput ref={passwordBox} accessibilityLabel="오너 비밀번호" value={password}
                secureTextEntry style={s.input} onChangeText={setPassword} onSubmitEditing={submit}/>
            </View>
            {info.mode!=="live"?<Check label="이 기기에서 7일간 자동 로그인" value={remember} onChange={setRemember}/>:
              <Text style={s.error}>실전 계좌에는 자동 로그인을 사용할 수 없습니다.</Text>}
            <Pressable onPress={submit} disabled={!canLogin} accessibilityRole="button" accessibilityLabel="로그인"
              accessibilityState={{disabled:!canLogin}} style={({pressed})=>[s.primary,(!canLogin||pressed)&&s.dim]}>
              <Text style={s.primaryText}>로그인  →</Text>
            </Pressable>
          </>:<>
            {info && <Text style={s.body}>웹 대시보드의 운영·계좌 → Windows 로그인 관리에서 앱 아이디를 등록해 주세요.</Text>}
            <Button secondary onPress={()=>void run("연결을 확인하고 있습니다",async()=>setInfo(await client.inspect(address)))}>다시 확인</Button>
          </>}
          {info?.mode==="fixture" && info.demo && <Button secondary onPress={()=>
            void run("합성 계좌를 열고 있습니다",async()=>enter(await client.demo(address)))}>검증용 합성 계좌 열기</Button>}
        </>}
        {!!notice && <Text accessibilityRole="alert" style={s.error}>{notice}</Text>}
      </View>
    </ScrollView>
    <View style={[s.bar,s.bottom]}>
      <Text numberOfLines={1} style={[s.note,s.shrink]}>{target}</Text>
      <Pressable accessibilityRole="button" onPress={toggleSettings} disabled={!!busy||resumeOffered}
        style={[s.settings,(!!busy||resumeOffered)&&s.dim]}>
        <Text style={s.link}>{settings?"로그인 화면":"연결 설정"}</Text>
      </Pressable>
    </View>
  </View>;
}

type Device={id:string;createdAt:number;expiresAt:number;lastUsedAt:number;current:boolean};
type Change={type:"id"}|{type:"revoke";device?:Device};
const when=(t:number)=>new Date(t).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false});

export function LoginManagement({session,expired,signOut}:{session:OwnerSession;expired:Exit;signOut:SignOut}){
  const [devices,setDevices]=useState<Device[]>();
  const [change,setChange]=useState<Change>();
  const [nextId,setNextId]=useState("");
  const [password,setPassword]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const inFlight=useRef(false);
  if(!identity || !session.loginId)return null;
  const client=identity;
  const editing=change?.type==="id";
  function prepare(next?:Change){
    setChange(next);setNextId("");setPassword("");setError("");
  }
  async function act(mutation?:Change){
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setError("");setPassword("");
    try {
      if(mutation){
        const result=mutation.type==="id"?
          await client.manage<{reauthenticate:boolean}>(session,"/api/desktop-login-id",{loginId:nextId,password}):
          await client.manage<{reauthenticate:boolean}>(session,"/api/desktop-sessions",
            mutation.device?{id:mutation.device.id,password}:{revokeAll:true,password});
        prepare();
        if(result.reauthenticate){
          if(mutation.type==="id")signOut("아이디가 변경되었습니다. 새 아이디로 로그인하세요.",nextId);
          else signOut("기기 인증이 해제되었습니다.");
          return;
        }
      }
      const list=await client.manage<{sessions:Device[]}>(session,"/api/desktop-sessions");
      setDevices(list.sessions);
    }catch(e){
      if(e instanceof HttpError&&e.status===401)expired();
      else setError(errorText(e));
    }finally{inFlight.current=false;setBusy(false);}
  }
  return <Box title="Windows 로그인 관리">
    <View style={s.line}>
      <Text style={s.body}>앱 아이디  {session.loginId}</Text>
      <Button secondary disabled={busy} onPress={()=>prepare({type:"id"})}>아이디 변경</Button>
      <Button secondary disabled={busy} onPress={()=>{prepare();void act();}}>{devices?"기기 새로고침":"자동 로그인 기기 확인"}</Button>
    </View>
    {devices?.length===0 && <Text style={s.note}>자동 로그인으로 등록한 기기가 없습니다.</Text>}
    {devices?.map((device,index)=><View style={s.device} key={device.id}>
      <View style={s.field}>
        <Text style={s.label}>{device.current?"이 기기":"Windows 기기 "+(index+1)}</Text>
        <Text style={s.note}>등록 {when(device.createdAt)} · 최근 로그인 {when(device.lastUsedAt)} · 만료 {when(device.expiresAt)} KST</Text>
      </View>
      <Button secondary disabled={busy} onPress={()=>prepare({type:"revoke",device})}>기기 해제</Button>
    </View>)}
    {!!devices?.length&&<Button secondary danger disabled={busy} onPress={()=>prepare({type:"revoke"})}>모든 Windows 기기 해제</Button>}
    {change&&<View style={s.confirm}>
      {editing?<React.Fragment>
        <Text style={s.label}>새 아이디</Text>
        <Text style={s.note}>한글·영문·숫자·마침표·밑줄·하이픈 3~32자입니다. 대소문자를 구분합니다.</Text>
        <TextInput accessibilityLabel="새 아이디" maxLength={32} style={s.input} value={nextId}
          autoCorrect={false} autoCapitalize="none" editable={!busy} onChangeText={setNextId}/>
        <Text style={s.error}>아이디를 바꾸면 모든 Windows 앱에서 다시 로그인해야 합니다.</Text>
      </React.Fragment>:<Text style={s.error}>
        {change.device ? (change.device.current?"이 기기":when(change.device.createdAt)+" KST 등록 기기")+"의 로그인을 해제합니다.":
          "이 기기를 포함한 모든 Windows 앱의 로그인을 해제합니다."}
      </Text>}
      <Text style={s.label}>오너 비밀번호 확인</Text>
      <TextInput style={s.input} secureTextEntry value={password} onChangeText={setPassword} accessibilityLabel="오너 비밀번호 확인" editable={!busy}/>
      <View style={s.line}>
        <Button onPress={()=>void act(change)} disabled={busy||!password||editing&&(!validId(nextId)||nextId===session.loginId)}>
          {editing?"변경 후 로그아웃":"해제 확인"}
        </Button>
        <Button secondary disabled={busy} onPress={()=>prepare()}>취소</Button>
      </View>
    </View>}
    {busy&&<ActivityIndicator color={theme.mint}/>}
    {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </Box>;
}

const s=StyleSheet.create({
  root:{flex:1,backgroundColor:theme.background},
  bar:{backgroundColor:theme.nav,paddingHorizontal:22,paddingVertical:10,minHeight:52,
    flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap",
    borderBottomWidth:1,borderColor:theme.border},
  line:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:10},
  logo:{color:theme.nav,backgroundColor:theme.mint,fontWeight:"800",fontSize:21,width:28,height:28,
    lineHeight:26,textAlign:"center",borderRadius:8},
  brand:{color:theme.text,fontSize:16,fontWeight:"700"},
  tag:{color:theme.mint,backgroundColor:theme.selected,paddingHorizontal:11,paddingVertical:6,fontSize:12,borderRadius:7},
  live:{backgroundColor:theme.alert,color:theme.danger},
  scroll:{flex:1},
  center:{flexGrow:1,justifyContent:"center",alignItems:"center",padding:14},
  card:{width:"100%",maxWidth:408,padding:24,borderRadius:16,borderWidth:1,borderColor:theme.border,
    backgroundColor:theme.panel,gap:13},
  wait:{gap:14,paddingVertical:18,alignItems:"center"},
  intro:{gap:4,marginBottom:3},
  title:{fontSize:27,fontWeight:"700",color:theme.text},
  body:{fontSize:14,color:theme.text},
  shrink:{flexShrink:1},
  note:{fontSize:13,color:theme.muted},
  field:{gap:6,flexShrink:1},
  label:{color:theme.text,fontWeight:"600",fontSize:13},
  input:{borderWidth:1,borderRadius:8,borderColor:theme.fieldBorder,backgroundColor:theme.field,
    paddingHorizontal:12,paddingVertical:9,minHeight:43,color:theme.text,fontSize:15},
  option:{flexDirection:"row",gap:9,minHeight:32,alignItems:"center"},
  check:{width:19,height:19,borderRadius:5,borderWidth:1,borderColor:theme.muted,alignItems:"center",justifyContent:"center"},
  checked:{backgroundColor:theme.mint,borderColor:theme.mint},
  tick:{color:theme.onMint,fontWeight:"800",fontSize:13},
  primary:{width:"100%",minHeight:44,paddingVertical:9,alignItems:"center",justifyContent:"center",
    borderRadius:8,backgroundColor:theme.mint},
  primaryText:{color:theme.onMint,fontWeight:"700",fontSize:15},
  dim:{opacity:0.6},
  error:{fontSize:14,color:theme.danger},
  bottom:{borderTopWidth:1,borderBottomWidth:0,paddingVertical:4,minHeight:48},
  settings:{paddingHorizontal:8,paddingVertical:10},
  link:{fontSize:14,fontWeight:"600",color:theme.mint},
  device:{flexDirection:"row",flexWrap:"wrap",alignItems:"center",justifyContent:"space-between",gap:8,
    borderTopWidth:1,borderColor:theme.border,paddingTop:10},
  confirm:{alignSelf:"flex-start",width:"100%",maxWidth:560,backgroundColor:theme.panel2,borderRadius:9,padding:14,gap:10},
});
