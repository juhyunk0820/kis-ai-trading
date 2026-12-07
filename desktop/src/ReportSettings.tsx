import React, {useState} from "react";
import {StyleSheet, Text, TextInput, View} from "react-native";
import {Button} from "./controls";
import {request, type Session} from "./connection";
import {theme} from "./theme";

type Policy = {
  enabled: boolean;
  version: number;
  prompts: Record<string, string>;
  formats: {kind: string; title: string}[];
  maxLength: number;
};
const path = "/api/report-settings";

export function ReportSettings({session}: {session:Session}) {
  const [draft,setDraft] = useState<Policy | null>(null);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  async function open() {
    setNotice("");
    setBusy(true);
    try {
      const policy = await request<Policy>(session.base,path,session.token);
      setDraft({...policy,prompts:Object.fromEntries(policy.formats.map(f=>[f.kind,policy.prompts[f.kind] ?? ""]))});
    } catch (e) { setNotice((e as Error).message); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setNotice("");
    try {
      await request<Policy>(session.base,path,session.token,
        {expectedVersion:draft.version,enabled:draft.enabled,prompts:draft.prompts});
      setDraft(null);
      setNotice(draft.enabled ? "정기 발행 설정을 저장했습니다." : "정기 보고서 발행을 중지했습니다.");
    } catch (e) { setNotice((e as Error).message); }
    finally { setBusy(false); }
  }
  return <View style={s.section}>
    {!draft ? <Button secondary disabled={busy} onPress={()=>void open()}>보고서 발행 설정</Button> : <>
      <View style={s.actions}>
        <Button selected={draft.enabled} secondary={!draft.enabled} disabled={busy}
          onPress={()=>setDraft({...draft,enabled:true})}>정기 발행 켜기</Button>
        <Button selected={!draft.enabled} secondary={draft.enabled} disabled={busy}
          onPress={()=>setDraft({...draft,enabled:false})}>정기 발행 중지</Button>
      </View>
      <Text style={s.note}>중지 중 지난 예약은 건너뜁니다. 수동 생성과 AX 요청은 계속 사용할 수 있습니다.</Text>
      <Text style={s.note}>프롬프트로 AI 해설의 제목, 구성, 길이를 정할 수 있습니다. 비워 두면 기본 양식을 사용합니다.</Text>
      {draft.formats.map(({kind,title})=><View key={kind} style={s.field}>
        <Text style={s.label}>{title}</Text>
        <TextInput accessibilityLabel={title+" 프롬프트"} style={s.input} multiline
          maxLength={draft.maxLength} editable={!busy} value={draft.prompts[kind] ?? ""}
          onChangeText={prompt=>setDraft(current=>current && {...current,prompts:{...current.prompts,[kind]:prompt}})}
          placeholder="기본 양식" placeholderTextColor={theme.muted} />
      </View>)}
      <View style={s.actions}>
        <Button disabled={busy} onPress={()=>void save()}>설정 저장</Button>
        <Button secondary disabled={busy} onPress={()=>{setDraft(null);setNotice("");}}>닫기</Button>
      </View>
    </>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.note}>{notice}</Text>}
  </View>;
}

const s = StyleSheet.create({
  section:{gap:9,alignItems:"flex-start"},
  actions:{flexDirection:"row",gap:8,flexWrap:"wrap"},
  field:{gap:5,alignSelf:"stretch"},
  label:{color:theme.text,fontWeight:"600"},
  note:{color:theme.muted},
  input:{color:theme.text,backgroundColor:theme.nav,borderColor:theme.fieldBorder,borderWidth:1,
    borderRadius:5,padding:8,minHeight:65,textAlignVertical:"top"},
});
