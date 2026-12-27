"use strict";
// Deliberately separate from the controls that schedule, resume or rerun jobs.
const oversightView=(()=>{
  const sections=[["performance","성과","마감 평가 검증본"],["risk","위험","현재 저장된 계좌·주문 자료"],
    ["coverage","판단 자료","판단 원본과 연결 상태"]];
  const state=s=>s==="ok"?"확인":s==="warning"?"주의":"미확인";
  const row=body=>'<div class="q-row">'+body+'</div>';
  const info=text=>'<p class="meta">'+esc(text)+'</p>';
  const warn=text=>'<strong class="q-warn">'+esc(text)+'</strong>';
  const btn=(name,label,disabled=false)=>'<button type="button" data-oversight="'+name+'"'+
    (disabled?' disabled':'')+'>'+label+'</button>';
  function metricGroup([key,title,source],data){
    const items=data[key],total=items.length;
    const alerts=items.filter(m=>m.state==="warning").length;
    const pending=items.filter(m=>m.state!=="warning"&&m.state!=="ok").length;
    return '<details'+(alerts?' open':'')+'><summary>'+title+' · '+source+' · '+
      (total?total+'개 중 주의 '+alerts+' · 미확인 '+pending:'자료 미확인')+'</summary>'+
      (total?items.map(m=>'<div class="q-card">'+row('<h4>'+esc(m.label)+'</h4><strong>'+esc(m.value)+'</strong>'+
        '<span class="'+(m.state==="ok"?'q-ok':'q-warn')+'">'+state(m.state)+'</span>')+
        (m.note?info(m.note):'')+'</div>').join(""):info("표시할 자료가 없습니다."))+'</details>';
  }
  function unresolved(list){
    if(list===null)return warn("미해결 대사 목록 조회 실패 · 주문 상태를 확인하지 못했습니다.");
    if(!list.length)return info("미해결 대사 내역이 없습니다.");
    return '<details open><summary>미해결 대사 '+list.length+'건</summary>'+list.map(r=>
      '<div class="q-card">'+row('<strong>'+esc((r.market==="US"?"미국":r.market==="KR"?"국내":r.market)+" · "+r.symbol)+'</strong>'+
        warn(r.day||"거래일 미확인")) +info(r.note)+info("주문 참조 · "+r.id)+'</div>').join("")+'</details>';
  }
  function report(data){
    if(!Number.isFinite(Date.parse(data?.asOf))||sections.some(([k])=>!Array.isArray(data[k]))||
      !(data.unresolved===null||Array.isArray(data.unresolved)))throw Error("점검 자료 형식을 확인할 수 없습니다.");
    const at=new Date(Date.parse(data.asOf)+9*3600000).toISOString().slice(0,19).replace("T"," ");
    return info("점검 시각 · "+at+" KST")+unresolved(data.unresolved)+sections.map(s=>metricGroup(s,data)).join("");
  }
  function mount(root){
    let generation=0,open=false,busy=false,body="";
    function draw(){
      const controls=open?btn("refresh","점검 새로고침",busy)+btn("close","점검 닫기"):btn("open","점검 열기");
      root.innerHTML='<section class="panel">'+row('<h2>성과·위험 점검</h2>'+controls)+
        info("오너 조회 전용 · 주문·전략·한도를 변경하지 않습니다.")+
        (open?(busy?'<p role="status">점검 자료를 확인하고 있습니다…</p>':body):'')+'</section>';
    }
    async function load(){
      if(busy||!root.isConnected)return;
      const mine=++generation;
      open=busy=true;body="";draw();
      try{
        const data=await request("/api/ai/quality/oversight");
        if(root.isConnected&&mine===generation)body=report(data);
      }catch(e){
        if(root.isConnected&&mine===generation)body=warn("점검 조회 실패 · "+(e.message||"잠시 뒤 다시 조회하세요."));
      }finally{
        if(root.isConnected&&mine===generation){busy=false;draw();}
      }
    }
    root.onclick=event=>{
      const action=event.target.closest("[data-oversight]")?.dataset.oversight;
      if(action==="close"){generation++;open=busy=false;body="";draw();}
      if(action==="open"||action==="refresh")void load();
    };
    draw();
  }
  return {mount};
})();
