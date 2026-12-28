"use strict";
const shadowView=(()=>{
  const path="/api/ai/quality/shadow";
  const split=key=>key==="holdout"?"독립 평가":key==="review"?"검토용":"표본 구분 보류";
  const market=m=>m==="US"?"미국":"국내";
  const names=new Map(Object.entries({buy:"매수",sell:"매도",hold:"명시 보류",market_hold:"시장 보류",unselected:"미선정",
    invalid:"판단 무효",risk:"위험 한도",unknown:"구매력 미확인",quantity:"수량 제한",budget:"공동 예산",stopped:"정지",reduced:"축소",
    missing:"근거 미확인",counter:"반대 근거",holding:"보유 수량 초과",held:"보유량 미확인",stale:"구매력 만료"}));
  const label=value=>names.get(value)||value||"—";
  const call=(kind,qty)=>label(kind)+(qty==null?"":" "+qty.toLocaleString("ko-KR")+"주");
  const verified=(kind,qty,block)=>kind==="hold"&&block?"차단 ("+label(block)+")":call(kind,qty);
  const pct=(n,suffix="%")=>Number.isFinite(n)?(n>0?"+":"")+n.toFixed(2)+suffix:"미확인";
  const row=html=>'<div class="q-row">'+html+'</div>';
  const text=v=>'<p class="meta">'+esc(v)+'</p>';
  const button=(key,value,selected=false,disabled=false)=>'<button type="button" data-shadow="'+esc(key)+'" aria-pressed="'+selected+'"'+
    (disabled?" disabled":"")+'>'+esc(value)+'</button>';
  const title=s=>market(s.market)+" · "+s.day+" · "+split(s.split);
  function result(d){
    if(d.simulated!==true||d.orders!==0||d.calls!==0||d.costUsd!==0)throw Error("격리 실행 결과를 확인할 수 없습니다.");
    const mature=d.rows.filter(r=>r.levels.some(v=>v.horizon===20&&Number.isFinite(v.relativePct))).length;
    return '<section class="q-card"><h3>'+esc(title(d))+'</h3>'+
      row('<strong>검증 통과 · 기존 '+esc(d.counts.before)+'건 → 모사 '+esc(d.counts.after)+'건</strong><strong class="q-ok">변경 '+esc(d.counts.changed)+'건</strong>')+
      (d.marketHolds?text("기존 시장 보류 · 매수 "+(d.marketHolds.buy?"있음":"없음")+" · 매도 "+(d.marketHolds.sell?"있음":"없음")):"")+
      text("규칙 모사 · 모델 호출 0회 · 0 USD · 주문 0건 · "+Math.round(d.elapsedMs)+"ms")+
      text("20거래일 상대 성과 확인 "+mature+" / "+d.rows.length+"건 · 매수 방향 기준이며 실제 체결 손익과 구분합니다.")+
      text(d.note)+(!mature?text("20거래일 판단 보류 · 필요한 종가와 기준 지수가 확보된 표본이 없습니다."):"")+
      d.rows.map(r=>{
        const before=verified(r.before,r.qtyBefore,r.oldBlock),after=verified(r.after,r.qtyAfter,r.newBlock);
        return '<details'+(r.changed?" open":"")+'><summary>'+
        esc([r.symbol||r.ref,"검증 후",before+" → "+after,r.changed?"변경":"동일"].join(" · "))+'</summary>'+
        text("기존 · 원 제안 "+call(r.rawBefore,r.requestedBefore)+" → 검증 후 "+before)+
        text("모사 · 원 제안 "+call(r.rawAfter,r.requestedAfter)+" → 검증 후 "+after)+
        text("보강 근거 "+r.extra+"건 · "+r.reason)+(r.check?text("제출 조건 · "+r.check):"")+
        '<div class="ops-scroll"><table class="ops-table"><thead><tr><th>거래일</th><th>종목</th><th>지수</th><th>상대</th><th>상태</th></tr></thead><tbody>'+
        r.levels.map(v=>'<tr>'+[v.horizon+"일",pct(v.stockPct),pct(v.benchmarkPct),pct(v.relativePct,"%p"),
          v.reason||(Number.isFinite(v.relativePct)?"확인":"미확인")].map(x=>'<td>'+esc(x)+'</td>').join("")+'</tr>').join("")+
        '</tbody></table></div></details>';
      }).join("")+text("실험 ID · "+d.id)+'</section>';
  }

  function mount(root){
    let list=null,active=-1,report="",message="",busy=false;
    const current=()=>root.isConnected&&root.onclick===click;
    function draw(){
      const items=list?.items||[];
      const count=items.filter(i=>i.available).length;
      root.innerHTML='<section class="panel">'+row('<h2>장전 판단 병행 비교</h2>'+button("refresh","목록 새로고침",false,busy))+
        text("과거 장전 입력과 근거 보강 규칙 비교 · 모의 전용 · 자동매매 설정 유지")+
        text("최근 40회 중 자동으로 고정한 집단의 구분만 표시합니다. 구분을 보류한 회차도 원본이 확인되면 개별 비교할 수 있습니다.")+
        (list?text("검증된 회차 "+count+" / "+items.length+"건 · 독립 평가 "+items.filter(i=>i.split==="holdout"&&i.available).length+"건")+
          text(list.note)+(count?"":text("비교 가능한 회차가 없습니다.")):"")+
        (message?'<p role="status" aria-live="polite">'+esc(message)+'</p>':"")+
        row(items.map((s,i)=>s.available?button(i,title(s),i===active,busy):"").join(""))+
        (count<items.length?'<details><summary>제외된 회차 '+(items.length-count)+'건</summary>'+
          items.filter(s=>!s.available).map(s=>text(title(s)+" · "+(s.reason||"원본 미확인"))).join("")+'</details>':"")+
        report+'</section>';
    }
    async function load(index){
      if(busy||!current())return;
      const picked=index===-1?null:list?.items[index];
      if(index!==-1&&!picked?.available)return;
      if(!picked)list=null;
      busy=true;report="";message=picked?"동일 조건 비교 중…":"원본과 판본 확인 중…";active=index;draw();
      try{
        if(picked){
          const value=await request(path,{marker:picked.marker,revision:picked.revision});
          if(!current())return;
          if(value.market!==picked.market||value.day!==picked.day||value.split!==picked.split)throw Error("회차가 변경되었습니다. 목록을 다시 조회하세요.");
          report=result(value);
        }else list=await request(path);
        message="";
      }catch(e){message=e.message||"비교를 완료할 수 없습니다.";}
      finally{busy=false;if(current())draw();}
    }
    function click(event){
      const key=event.target.closest("[data-shadow]")?.dataset.shadow;
      if(key==="refresh")void load(-1);
      else if(key&&/^\d+$/.test(key))void load(Number(key));
    }
    root.onclick=click;
    void load(-1);
  }
  return {mount};
})();
