"use strict";
// The only supported format is the desk's own UTF-8 template. A brokerage
// export, an arbitrary spreadsheet formula or an unconfirmed zero is not input.
const navBatch = (() => {
  const header = ["평가일(KST)","평가시각(UTC)","직전평가시각(UTC)","전체평가액","수수료","세금","미반영비용잔액",
    "외부입금","외부출금","입출금시점","달러자산","원달러환율","확인키"];
  const exposure = flag => flag == null ? "" : flag ? "보유" : "없음";
  function template(data) {
    return [header,...data.rows.map(r=>[r.day,r.valuationAt,r.previousAt,r.navKrw,"","","","","","",
      exposure(r.usdExposure),r.fx,r.key])].map(row=>row.join(",")).join("\r\n");
  }
  function parse(text,data,readStatement) {
    if (text.length>65536) throw Error("명세는 64KB 이내로 입력하세요.");
    const lines=text.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
    const sep=lines[0].includes("\t")?"\t":",";
    if (lines.shift()!==header.join(sep) || !lines.length || lines.length>31)
      throw Error("전용 CSV의 제목 행과 1~31일의 명세를 입력하세요.");
    const seen=new Set();
    return lines.map((line,i)=>{
      try {
        const cells=line.split(sep).map(x=>x.trim());
        const [day,at,previous,navKrw,feesKrw,taxKrw,outstandingKrw,depositKrw,withdrawalKrw,time,usd,fx,key]=cells;
        const row=data.rows.find(r=>r.day===day);
        if (cells.length!==header.length || !row || at!==row.valuationAt || previous!==(row.previousAt??"") || key!==row.key)
          throw Error("현재 조회 기간의 미확인 날짜와 평가 시각, 확인키를 확인하세요.");
        if (seen.has(day)) throw Error("중복된 날짜입니다.");
        seen.add(day);
        const timing=new Map([["없음","none"],["기말","end"],["장중","intraday"]]).get(time);
        if (!timing || !["보유","없음"].includes(usd)) throw Error("입출금 시점과 달러 자산을 확인하세요.");
        if (usd==="없음" && fx!=="") throw Error("달러 자산이 없으면 환율을 비워 두세요.");
        const result=readStatement({day,revision:0,valuation:{at}},
          {confirmed:"on",timing,navKrw,feesKrw,taxKrw,outstandingKrw,depositKrw,withdrawalKrw,usdExposure:String(usd==="보유"),fx});
        if (result.navKrw<=result.outstandingKrw ||
            ["navKrw","fx","usdExposure"].some(field=>row[field]!=null && row[field]!==result[field]))
          throw Error("계좌 평가와 일치하지 않거나 미반영 비용이 너무 큽니다.");
        return {...result,key,previousAt:row.previousAt};
      } catch(error) { throw Error((i+2)+"행 · "+error.message); }
    });
  }
  const html = `<details class="panel ev-batch" data-nav-batch>
    <summary>미확인 명세 일괄 입력 · 전용 CSV</summary>
    <p>조회일을 포함한 31일 중 마감된 미확인 날짜만 담습니다. KIS 원본 파일은 읽지 않습니다.
      증권사 명세를 보고 빈칸을 채우고 확인하지 않은 행은 삭제하세요. 기존 명세는 일별 화면에서 정정하세요.</p>
    <div class="ev-toolbar"><button type="button" data-nav-download disabled>전용 양식 받기</button>
      <label>입력한 CSV 선택 <input type="file" data-nav-file accept=".csv,text/csv" disabled></label></div>
    <small>시각과 확인키는 유지하세요. 원화 금액은 쉼표 없이 입력하고, 거래가 없을 때만 0을 적으세요.
      미반영 비용은 전체 평가액에서 아직 빠지지 않은 누적 잔액입니다. 내부 환전은 입출금에서 제외하세요.</small>
    <small>입출금 시점은 없음·기말·장중, 달러 자산은 보유·없음 중 하나를 입력하세요.
      장중 입출금이 있으면 해당 구간 수익률은 보류됩니다. 달러 자산을 보유한 날에만 KIS 환율을 입력하세요.</small>
    <textarea data-nav-text autocomplete="off" spellcheck="false" maxlength="65536" aria-label="전용 CSV 붙여넣기" placeholder="제목 행을 포함한 CSV 또는 표를 붙여넣을 수도 있습니다." disabled></textarea>
    <button type="button" data-nav-preview disabled>미리보기</button>
    <p role="status" data-nav-status></p><div data-nav-table></div>
    <div data-nav-controls hidden><label class="ev-check"><input type="checkbox" data-nav-check>
      모든 행을 증권사 명세와 직접 대조했습니다. 성과 평가에만 사용합니다.</label>
      <button type="button" class="primary" data-nav-save disabled>신규 명세 일괄 저장</button></div>
  </details>`;
  function mount(box,path,readStatement,save) {
    const el=name=>box.querySelector("[data-nav-"+name+"]");
    let data=null,rows=null,revision=0;
    const info=message=>{el("status").textContent=message;};
    function clear() {
      rows=null;
      revision++;
      el("table").replaceChildren();
      el("controls").hidden=true;
      el("check").checked=false;
      el("save").disabled=true;
      info("");
    }
    box.ontoggle=async()=>{
      if (!box.open || data) return;
      const id=++revision;
      info("미확인 날짜 조회 중…");
      try {
        const result=await request(path);
        if (!box.isConnected || id!==revision) return;
        if (!result.rows.length) return info("이 기간에는 일괄 입력할 미확인 날짜가 없습니다.");
        data=result;
        for (const name of ["download","file","text","preview"]) el(name).disabled=false;
        info(data.from+" ~ "+data.through+" · 미확인 "+data.rows.length+"일");
      } catch { info("양식을 읽지 못했습니다. 닫았다가 다시 열어 주세요."); }
    };
    el("download").onclick=()=>{
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob(["\uFEFF",template(data)],{type:"text/csv;charset=utf-8"}));
      a.download="KIS-"+data.from+"-"+data.through+".csv";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    };
    el("text").oninput=clear;
    el("file").onchange=async()=>{
      clear();
      const id=revision,file=el("file").files[0];
      el("file").value="";
      el("text").value="";
      if (!file) return;
      if (file.size>65536) return info("64KB 이내의 전용 CSV만 선택하세요.");
      try {
        const text=await file.text();
        if (id===revision && box.isConnected) el("text").value=text;
      } catch { if (id===revision) info("파일을 읽지 못했습니다."); }
    };
    el("preview").onclick=()=>{
      clear();
      try {
        rows=parse(el("text").value,data,readStatement);
        const table=document.createElement("table");
        for (const values of [["평가일","평가 시각","평가액","수수료","세금","미반영 잔액","입금","출금","시점","달러","환율"],
          ...rows.map(r=>[r.day,clock(r.valuationAt),r.navKrw,r.feesKrw,r.taxKrw,r.outstandingKrw,r.depositKrw,r.withdrawalKrw,
            {none:"없음",end:"기말",intraday:"장중"}[r.timing],exposure(r.usdExposure),r.fx??"—"])]) {
          const tr=table.insertRow();
          for (const value of values) tr.insertCell().textContent=value;
        }
        el("table").append(table);
        el("controls").hidden=false;
        info(rows.length+"일 미리보기 · 원화 기준 · 아직 저장하지 않았습니다.");
      } catch(error) { info(error.message); }
    };
    el("check").onchange=()=>{ el("save").disabled=!rows || !el("check").checked; };
    el("save").onclick=async()=>{
      if (!rows || !el("check").checked) return;
      const batch=rows;
      clear();
      info("명세를 저장하고 있습니다.");
      try { await save(path,batch); }
      catch (error) { info(error.message); }
    };
  }
  return {html,mount,template,parse};
})();
