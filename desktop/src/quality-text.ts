export const qualityTabs=[["quality","품질"],["compare","모델 비교"],["jobs","자동 점검"],["budgets","예산·사용량"]] as const;
export type QualityTab=typeof qualityTabs[number][0];
export const scopes={
  ax:{name:"AX 30문항",task:"ax_read",calls:56},
  report:{name:"보고서 6문항",task:"portfolio_report",calls:12},
  smoke:{name:"보고서 1문항 확인",task:"portfolio_report",calls:1},
};
export type Scope=keyof typeof scopes;
export const label=(id:string):string=>({
  ax_read:"AX 조회",portfolio_report:"포트폴리오 평가서",supervisor:"총괄 AI",report:"보고서",preopen:"장전 판단",
  weekly_review:"주간 리뷰",strategy_lab:"전략 연구",knowledge:"지식 저장소",other:"기타",promote:"적용",rollback:"복구",role:"역할 설정",
  simulation:"AX 합성", "report-simulation":"보고서 합성","model-ax":"AX 모델 비교","model-report":"보고서 모델 비교",
  smoke:"보고서 1건",approved:"승인",cancelled:"취소",expired:"만료",failed:"실패",completed:"완료",running:"실행 중",pending:"대기",
  queued:"대기",blocked:"중단",hold:"보류",buy:"매수",sell:"매도",unselected:"미선정",
  waiting_data:"자료 대기",retry_wait:"재시도 대기",published:"발행 완료",summarized:"집계 완료",ax_answer:"AX 대화",
} as Record<string,string>)[id]??id;
export const dollars=(n?:number|null)=>n==null?"미확정":n>0&&n<1e-10?"<$0.0000000001":"$"+n.toFixed(10).replace(/\.?0+$/,"");
export const seconds=(n?:number|null)=>n==null?"미확정":n&&Math.abs(n)<10?n.toFixed(3)+"ms":(n/1000).toFixed(2)+"초";
export function trial(scope:Scope,current:string,candidate:string,cap:string){
  const models=scope==="smoke"?[candidate.trim()]:[current,candidate.trim()];
  if(new Set(models).size!==models.length||models.some(m=>!/^[a-zA-Z0-9._:-]{1,64}$/.test(m)))return null;
  if(!/^\d+(?:\.\d{1,6})?$/.test(cap)||!(Number(cap)>0&&Number(cap)<=1000000))return null;
  return {models,maxUsd:Number(cap),maxCalls:scopes[scope].calls,scope};
}
export function budgetInput(limit:string,threshold:string,block:boolean,experiment:boolean){
  const value=limit.trim();
  if((value&&(!/^\d+(?:\.\d{1,10})?$/.test(value)||Number(value)<=0||Number(value)>=1e12))||
    (!value&&block&&!experiment)||!/^\d{1,2}$/.test(threshold)||!Number(threshold))return null;
  return {limitUsd:value?Number(value):null,warnPct:Number(threshold),policy:experiment||block?"block":"warn"};
}
export function parseStudy(raw:string){
  if(raw.length>65536)throw Error("측정 파일은 최대 64KB입니다.");
  try{
    const value:unknown=JSON.parse(raw.trim());
    if(value&&typeof value==="object"&&!Array.isArray(value)&&"startedAt" in value&&"pairs" in value&&
      "version" in value&&value.version===1&&"study" in value&&value.study==="KIS AX paired review"&&
      "attempts" in value&&Array.isArray(value.attempts)&&value.attempts.length===6&&Object.keys(value).length===7)return value;
  }catch{}
  throw Error("AX-human 결과 파일의 JSON 전체를 붙여 넣으세요.");
}
