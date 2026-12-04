"use strict";

// The web dashboard and the Windows app use the same legend order, colors and exact arc geometry.
const assetDisplay = (() => {
  const stockColors = ["#77e5cc","#78aef9","#c291ed","#e99083","#8bc784","#eebc8c","#8295d5","#53b7c4"];
  const cashColors = ["#f3c977","#dbaa56"];
  const otherColor = "#8398ab";
  const krw = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:0});
  const usd = new Intl.NumberFormat("ko-KR",{minimumFractionDigits:2,maximumFractionDigits:2});
  const quantity = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:8});
  const percent = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:1});
  const money = (amount,currency) => Number.isFinite(amount) ? (currency==="USD" ? "$"+usd.format(amount) : krw.format(amount)+"원") : "확인 중";
  const share = n => !Number.isFinite(n) ? "—" : n>0 && n<0.1 ? "0.1% 미만" : percent.format(n)+"%";

  // SVG arcs work in both HTML and the Windows composition renderer. Amounts never enter the markup as strings.
  function donut(rows,total,backgroundColor) {
    if(!(total>0) || rows.some(row=>!Number.isFinite(row.amount) || row.amount<0))return null;
    const sectors=rows.filter(row=>row.amount>0);
    if(!sectors.length)return null;
    const radius=49,center=64;
    const point = fraction => {
      const a=fraction*2*Math.PI-Math.PI/2;
      return (center+radius*Math.cos(a)).toFixed(4)+" "+(center+radius*Math.sin(a)).toFixed(4);
    };
    let angle=0;
    const arcs=sectors.map((row,index)=>{
      if(sectors.length===1)return '<circle cx="64" cy="64" r="49" stroke="'+row.color+'"/>';
      const start=angle;
      angle=index===sectors.length-1?1:Math.min(1,start+row.amount/total);
      return '<path stroke="'+row.color+'" d="M '+point(start)+' A 49 49 0 '+(angle-start>0.5?1:0)+' 1 '+point(angle)+'"/>';
    }).join("");
    // A solid fill initializes the entire native image surface, including the hole and corners.
    const background = /^#[0-9a-f]{6}$/i.test(backgroundColor ?? "")
      ? '<rect width="128" height="128" fill="'+backgroundColor+'"/>'
      : "";
    return '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 128 128" aria-hidden="true">'+background+'<g fill="none" stroke-width="17">'+arcs+'</g></svg>';
  }

  function groupView(group,compact=false,backgroundColor) {
    const cash=group.items.filter(item=>item.kind==="cash");
    const stocks=group.items.filter(item=>item.kind==="stock").sort((a,b)=>
      (b.amount??-Infinity)-(a.amount??-Infinity) || a.label.localeCompare(b.label,"ko"));
    const visible = compact ? stocks.slice(0,5) : stocks;
    const rest=stocks.slice(visible.length);
    const itemRow = (item,color) => ({
      id:item.id, label:item.label, amount:item.amount, value:money(item.amount,group.currency), weight:share(item.weightPct),color,
      detail:item.kind==="stock" ? [item.market==="US"?"미국":item.market==="KR"?"국내":null,item.symbol,Number.isFinite(item.quantity)?quantity.format(item.quantity)+"주":"수량 확인 중"].filter(Boolean).join(" · ") : ""
    });
    const rows=[...cash.map((item,i)=>itemRow(item,cashColors[i%cashColors.length])),
      ...visible.map((item,i)=>itemRow(item,stockColors[i%stockColors.length]))];
    if(rest.length){
      const amount=rest.every(item=>Number.isFinite(item.amount)) ? rest.reduce((n,item)=>n+item.amount,0) : null;
      rows.push({id:"remainder",label:"기타 "+rest.length+"종목",detail:"",amount,value:money(amount,group.currency),
        weight:share(group.total>0 && amount!==null ? amount/group.total*100 : null),color:otherColor});
    }
    const svg=donut(rows,group.total,backgroundColor);
    const deposits=cash.reduce((sum,item)=>sum+(item.amount??0),0);
    return {rows,svg,total:money(group.total,group.currency),cashWeight:svg && cash.length ? share(deposits/group.total*100) : "—",
      status:group.total===0?"평가 자산 없음":svg?null:"비중 산정 대기"};
  }
  return {groupView};
})();
if(typeof module!=="undefined" && module.exports)module.exports=assetDisplay;
