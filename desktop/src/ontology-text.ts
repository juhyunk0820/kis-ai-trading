const labels:Record<string,string>={
  buy:"매수",sell:"매도",hold:"명시 보류",market_hold:"시장 보류",unselected:"미선정",invalid:"검증 제외",
  absent:"확정된 계획 없음",orphan:"계획 표식 누락",missing:"원본 누락",present:"원본 보존",
  verified:"전달 확인",restricted:"사용 권한 제한",mismatch:"원본 불일치",
  no_candidate:"주문 후보 없음",pending:"승인 대기",dismissed:"거부",blocked:"제한",not_observed:"검사 기록 없음",
  unlinked:"주문 연결 미확인",not_submitted:"미제출",not_sent:"미전송",sending:"전송 확인 중",uncertain:"접수 확인 중",
  submitted:"접수",open:"접수",partial:"부분 체결",filled:"전량 체결",rejected:"거절",cancelled:"취소",unknown:"최종 상태 미확정",
  waiting:"대기",failed:"실패",committed:"확정",owner_chat:"오너 채팅",adopted:"채택 전략",signal:"신호",external:"외부 주문",
  unresolved:"출처 미확인",news:"기사",financial:"재무",disclosure:"공시",paused:"일시중지",risk:"위험 제한",mandate:"위임 한도",
  aigate:"매수 제한",quote:"시세",power:"가능 수량",closed:"장 종료",error:"오류",reduced:"수량 축소",stopped:"정지",
  quantity:"수량 제한",budget:"예산 제한"
};
export const label=(key?:string|null)=>key&&Object.hasOwn(labels,key)?labels[key]:"미확인";
export const shares=(n:number|null|undefined)=>n==null||!Number.isFinite(n)?"미확인":n.toLocaleString("ko-KR")+"주";
export const when=(s?:string|null)=>s&&Number.isFinite(Date.parse(s))?
  new Date(Date.parse(s)+9*3600000).toISOString().slice(0,19).replace("T"," ")+" KST":"시각 미확인";
export function evaluationRef(id:string){
  const hit=/^(KR|US)\/(\d{4}-\d{2}-\d{2})\/(S[1-9]\d*|market-(?:buy|sell))$/.exec(id);
  return hit?"decision:plan-"+hit[1]+"-"+hit[2]+":"+hit[3]:"";
}
export function ontologyPath(endpoint:string,params:Record<string,string|undefined>={}){
  const q=Object.entries(params).filter(([,v])=>v).map(([k,v])=>k+"="+encodeURIComponent(v!));
  return "/api/semantic/"+endpoint+(q.length?"?"+q.join("&"):"");
}
