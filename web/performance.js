import {ACCOUNT, prepare, measure, recentWindow, benchmark, preset, shiftMonth, monthBounds} from './performance-model.js';

const finite=Number.isFinite;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2});
const sign=v=>v>0?'+':'';
const won=(v,signed=true)=>finite(v)?(signed?sign(v):'')+number.format(v)+'원':'—';
const percent=new Intl.NumberFormat('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
const pct=v=>finite(v)?percent.format(Math.round(v*1e9)/1e9)+'%':'—';
const tone=v=>!finite(v)||!v?'':v>0?'p-pos':'p-neg';
const ink=(v,label)=>`<b class="${tone(v)}">${label}</b>`;
const action=(key,value,text,on=false,attr='')=>`<button type="button" data-p="${key}" data-v="${esc(value)}" class="${on?'p-on':''}" ${attr}>${text}</button>`;
const segment=(key,options,current)=>`<div class="p-seg">${Object.entries(options).map(([v,label])=>action(key,v,label,current===v,`aria-pressed="${current===v}"`)).join('')}</div>`;
const swatch=(i)=>`<i class="p-swatch p-c${i%6}"></i>`;
const colors=['var(--mint)','var(--p-indigo)','var(--gold)','var(--p-lilac)','var(--up)','var(--down)'];
const dateLabel=d=>d.slice(5).replace('-','.');
const dayBefore=d=>new Date(Date.parse(d)-86400000).toISOString().slice(0,10);
const metrics={rate:'수익률',value:'평가액',pnl:'손익',delta:'평가액 변동'};
const periods=[['week','1주'],['1','1개월'],['3','3개월'],['6','6개월'],['12','1년'],['all','전체']];
const empty=()=>({id:ACCOUNT,from:'',to:'',interval:'',group:'market',filter:'all',key:'last',order:-1,idx:'',metric:'',month:'',day:'',picks:[]});
let state=empty(), dataset, view, generation=0, fetched=0, busy=false, observer, cacheScope;
const names=id=>id===ACCOUNT?'전체 계좌':dataset.book.get(id)?.name||id;
const label=id=>esc(names(id));
const scope=id=>{const p=dataset.book.get(id);return p?{market:p.market,symbol:p.symbol}:{}};
const fmt=(key,n)=>key==='rate'?pct(n):won(n,key!=='value');
function pick(id) {
  return `<select aria-label="성과 대상" data-p="pick">${[ACCOUNT,...dataset.book.keys()].map(k=>
    `<option value="${esc(k)}" ${k===id?'selected':''}>${label(k)}${k===ACCOUNT?'':' · '+esc(dataset.book.get(k).symbol)}</option>`).join('')}</select>`;
}
function dates() {
  const {first,last}=dataset;
  const control=(key,title)=>`<label>${title} <input required type="date" aria-label="${title}" min="${first}" max="${last}" value="${state[key]}" name="${key}"></label>`;
  return `<div class="p-btw p-top"><div class="p-seg">${periods.map(([key,title])=>action('preset',key,title,state.interval===key,
    key!=='all'&&preset(last,key)<first?'disabled title="보유 기록이 부족합니다"':'')).join('')}</div>
    <details class="p-dates"><summary>${state.from} ~ ${state.to} ▾</summary>
    <form>${control('from','시작일')}${control('to','종료일')}<button type="submit">적용</button><small role="alert"></small></form></details></div>`;
}
function setPeriod(from,to,interval='') {
  Object.assign(state,{from,to,interval,month:to.slice(0,7),day:to});
}
function selectPreset(key){
  const {first,last}=dataset;
  setPeriod(key==='all'?first:preset(last,key),last,key);
}
function selectId(id) {
  state.id=id;
  if(!state.picks.includes(id))state.picks=[id,...state.picks.slice(0,3)];
}
function lines(values,x,y) {
  let started=false,path='';
  values.forEach((v,i)=>{
    if(finite(v))path+=(started?'L':'M')+x(i).toFixed(2)+','+y(v).toFixed(2);
    started=finite(v);
  });
  return path;
}
function spark(r) {
  const v=r.series.map(p=>p.value), a=v.filter(finite);
  if(!a.length)return '—';
  const lo=Math.min(...a),range=Math.max(...a)-lo;
  const path=lines(v,i=>2+i*108/Math.max(1,v.length-1),n=>range?27-24*(n-lo)/range:15);
  return `<svg viewBox="0 0 112 30" aria-label="평가액 추이" class="p-spark ${tone(r.delta)}"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;
}
function chart(host,tracks,key,short) {
  const W=Math.floor(host.clientWidth);
  if(!W)return;
  const points=tracks[0].series;
  const H=short?128:W<480?185:238;
  const format=n=>fmt(key,n);
  const nums=tracks.flatMap(t=>t.series.map(p=>p[key])).filter(finite);
  if(!nums.length || points.length<2){
    host.innerHTML='<div class="p-blank">선택한 구간에서 '+metrics[key]+' 추이를 계산할 수 없습니다.</div>';
    return;
  }
  let lo=Math.min(...nums),hi=Math.max(...nums);
  if(lo===hi){const margin=Math.max(0.01,Math.abs(hi)*.005);lo-=margin;hi+=margin;}
  const width=W-(W<320?10:Math.min(123,Math.max(56,Math.ceil(Math.max(format(hi).length,format(lo).length)*7.3))));
  const x=i=>6+i*(width-12)/(points.length-1),y=n=>15+(hi-n)*(H-30)/(hi-lo);
  let body='';
  for(let i=0;i<=(short?2:4);i++){
    const n=lo+(hi-lo)*i/(short?2:4), t=y(n);
    body+=`<path d="M6 ${t}H${width}" stroke="var(--line)"/>`;
    if(W>=320)body+=`<text x="${W-1}" y="${t+4}" text-anchor="end">${format(n)}</text>`;
  }
  if(lo<0&&hi>0)body+=`<path d="M6 ${y(0)}H${width}" stroke="var(--muted)" stroke-dasharray="3 4"/>`;
  const count=Math.min(points.length,Math.max(2,Math.floor(width/86)));
  for(let i=0;i<count;i++){
    const j=Math.round(i*(points.length-1)/(count-1));
    body+=`<text x="${x(j)}" y="${H+12}" text-anchor="${i===0?'start':i===count-1?'end':'middle'}">${dateLabel(points[j].day)}</text>`;
  }
  tracks.forEach((t,index)=>{
    const vals=t.series.map(p=>p[key]);
    const d=lines(vals,x,y);
    const color=colors[index%6];
    if(!index&&tracks.length===1&&d) {
      const fill=d.split('M').slice(1).map(s=>{
        const coords=s.split('L');
        return `M${s}L${coords.at(-1).split(',')[0]} ${H-10}H${coords[0].split(',')[0]}Z`;
      }).join('');
      body+=`<defs><linearGradient id="pfFade" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".24"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${fill}" fill="url(#pfFade)"/>`;
    }
    body+=`<path d="${d}" stroke="${color}" stroke-width="${index?2:2.6}" stroke-linejoin="round" fill="none" ${t.index?'stroke-dasharray="5 4"':''}/>`;
    vals.forEach((v,i)=>{
      if(finite(v)&&(!finite(vals[i-1])||!finite(vals[i+1])))body+=`<circle fill="${color}" cx="${x(i)}" cy="${y(v)}" r="3.4"/>`;
    });
  });
  host.innerHTML=`<svg width="100%" height="${H+19}" tabindex="0" role="slider" aria-label="${metrics[key]} 추이 · 좌우 방향키로 일자 이동" aria-valuemin="1" aria-valuemax="${points.length}">${body}<g></g></svg><div class="p-read"></div>`;
  const svg=host.querySelector('svg');
  let cursor=points.length-1;
  function read(i) {
    cursor=Math.max(0,Math.min(points.length-1,i));
    const j=cursor;
    svg.querySelector('g').innerHTML=`<path d="M${x(j)} 8V${H-7}" stroke="var(--muted)" stroke-dasharray="3 4"/>`+tracks.map((t,k)=>{
      const n=t.series[j]?.[key];
      return !finite(n)?'':`<circle cx="${x(j)}" cy="${y(n)}" r="4" fill="${colors[k]}" stroke="var(--panel)" stroke-width="1.5"/>`;
    }).join('');
    const out=host.lastElementChild;
    out.innerHTML=`<time>${points[j].day}</time>`+tracks.map((t,k)=>`<span>${swatch(k)}${esc(t.title)} <b>${format(t.series[j]?.[key])}</b></span>`).join('');
    svg.setAttribute('aria-valuenow',String(j+1));
    svg.setAttribute('aria-valuetext',out.textContent);
  }
  svg.onpointermove=e=>read(Math.round((e.clientX-svg.getBoundingClientRect().left-6)/(width-12)*(points.length-1)));
  svg.onkeydown=e=>{
    if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
      e.preventDefault();read(e.key==='Home'?0:e.key==='End'?points.length-1:cursor+(e.key==='ArrowRight'?1:-1));
    }
  };
  read(cursor);
}

function kpi(title,text,cls=''){return `<div><span>${title}</span><strong class="${cls}">${text}</strong></div>`;}
function note(r) {
  const account=r.id===ACCOUNT;
  const span=r.reason?recentWindow(dataset,r.id):null;
  const fix=span?action('span',r.id,`확인 구간 보기 · ${span.join(' ~ ')}`):'';
  const link=account&&view.owner&&view.snapshot?.mode==='paper'?action('go','statement','일별 명세'):account?'':action('go','markets','종목 분석 ↗');
  return `<div class="p-btw p-note"><div>${r.reason?'계산 보류 · '+esc(r.reason):r.rateReason?esc(r.rateReason):account?'순손익은 명세 순자산에서 외부 입출금을 조정한 금액입니다.':'거래 비용·배당 제외 · 매수 대금 반영 · 해외는 원화 환산 기준'}</div><div class="p-row">${fix}${link}</div></div>`;
}
function sourcePanel(r) {
  if(!view.owner||view.snapshot?.mode!=='paper')return '';
  const range=dataset.days.filter(d=>d.day>=r.from&&d.day<=r.to);
  if(!range.length||!range.some(d=>d.evidence))return '';
  const row=range.find(d=>d.day===state.checkDay)??range.at(-1);
  const e=row.evidence??{},selected=row.day;
  const checked=range.filter(d=>d.account.basis==='review').length;
  const formatDate=at=>new Date(at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const tr=(title,text,detail,ok=false)=>`<div class="p-proof"><span>${title}</span><b class="${ok?'p-proven':''}">${esc(text)}</b><small>${esc(detail)}</small></div>`;
  const exchange=(m,title)=>{
    const items=range.map(d=>d.evidence?.[m]).filter(Boolean);
    const count=k=>items.reduce((s,i)=>s+(i[k]??0),0);
    const item=e[m];
    const when=item?formatDate(item.asOf)+' 조회 · '+(item.complete?item.matched+'건 일치 / 주문 '+item.count+'건':'대사 필요'):'선택일 조회 대기';
    return tr(title+' · 기간 내 누적 체결',items.length?count('matched')+'건 일치 / 체결 주문 '+count('filled')+'건':'조회 대기',
      '거래일 기준 '+items.length+'일 조회 · '+when+(count('duplicates')?' · 중복 관측 '+count('duplicates')+'건 제외':''),
      items.length&&items.every(i=>i.complete&&i.filled===i.matched));
  };
  const desk=row.account.basis==='review';
  const detail=(source,value)=>finite(value)?won(value,false)+(row.at===source.at?'':' · '+formatDate(source.at)+' 수신'):'미수신';
  const pos=row.byId.get(r.id);
  const dollars=range.flatMap(d=>{
    const p=d.byId.get(r.id);
    return d.day>r.from&&finite(p?.pnlUsd)?[tr(d.day+' · 비용 전 손익',sign(p.pnlUsd)+number.format(p.pnlUsd)+' USD',
      '매수 '+number.format(p.grossBuysUsd)+' · 매도 '+number.format(p.grossSalesUsd)+' USD',true)]:[];
  });
  return `<section class="p-panel p-receipts" aria-label="한국투자증권 수집 내역">
    <div class="p-btw"><div><h3>KIS 자료 확인</h3><small>${r.from} ~ ${r.to} · 명세 확인 ${checked} / ${range.length}일</small></div>
    <label>조회일 <select data-p="checkDay" aria-label="자료 확인 날짜">${range.slice().reverse().map(d=>`<option value="${d.day}" ${d.day===selected?'selected':''}>${d.day}${d.partial?' · 집계 중':d.account.basis==='review'?' · 확인':''}</option>`).join('')}</select></label></div>
    <div class="p-proof-grid">
      ${exchange('KR','국내')}${exchange('US','미국')}
      ${tr('계좌 전체 · 외부 입출금',desk?'명세 확인':row.partial?'집계 중':'확인 필요',desk?'미반영 비용을 조정한 순자산 '+won(row.account.valueKrw,false):'환전 대금은 입출금에서 제외합니다.',desk)}
      ${tr('원·달러 평가 환율',finite(row.valuationFx)?number.format(row.valuationFx)+'원 / USD':'미확인','잔고 평가용입니다. 실제 환전에는 정산 내역이 필요합니다.',finite(row.valuationFx))}
    </div>
    ${r.id===ACCOUNT?'':`<div class="p-btw"><b>${label(r.id)} · ${selected}</b><span>${pos?.reason?esc(pos.reason):finite(pos?.pnlKrw)?'비용 전 손익 '+won(pos.pnlKrw):'대사 가능한 잔고 없음'}</span></div>`}
    ${dollars.length?`<div><b>미국 주식 · 달러로 대조된 매매일</b><p>계좌 잔고를 비교한 날짜입니다. 환전 정산 전에는 원화 성과에 합산하지 않습니다.</p><div class="p-proof-grid">${dollars.join('')}</div></div>`:''}
    <details class="p-method" data-proof ${state.proof?'open':''}><summary>잔고별 수신값과 수수료·세금</summary>
      <div class="p-proof-grid">${tr('국내 잔고 · 순자산',detail(e.local,e.local?.nav),'VTTC8434R · 국내 조회 범위')}
      ${tr('해외 잔고 · 총자산',detail(e.overseas,e.overseas?.assets),'VTRP6504R · 해외 조회 범위')}
      ${tr('국내 당일 제비용',detail(e.local,e.local?.costs),'수수료와 세금의 개별 확정값은 명세로 확인합니다.')}
      ${tr('수수료·세금 및 미반영 비용',desk?'명세 확인':'명세 필요','거래별 정산 전에는 개별 종목의 비용 전 손익만 계산합니다.',desk)}</div>
      <small>두 잔고의 평가 범위가 달라 합산하지 않습니다. 시각은 한국 시간이며 미국 주문은 현지 거래일 기준입니다. 조회하지 못한 항목은 0으로 처리하지 않습니다.</small>
    </details>
    <div class="p-btw"><small>일치 건수는 자동 수집한 주문 중 최종 체결 수량과 대금까지 대조한 건수입니다.</small>${action('go','statement','일별 명세 열기 ↗')}</div>
  </section>`;
}
function allocation(day) {
  const total=day?.account.assetsKrw;
  const title=`<div><h3>자산 구성</h3><small>${state.to} · 계좌 전체</small></div>`;
  if(!(total>0))return `<div class="p-panel">${title}<div class="p-blank">당일 잔고·환율 확인 대기</div></div>`;
  const map=new Map();
  for(const p of day.positions){
    if(!(p.quantity>0))continue;
    const key=state.group==='market'?(p.id.startsWith('US:')?'미국 주식':'국내 주식'):names(p.id)+' · '+dataset.book.get(p.id).symbol;
    map.set(key,(map.get(key)||0)+p.valueKrw);
  }
  const items=[...map].sort((a,b)=>b[1]-a[1]);
  if(items.length>5)items.push(['기타 종목',items.splice(5).reduce((a,b)=>a+b[1],0)]);
  items.push(['예수금',day.account.cashKrw]);
  const useRing=items.every(([,v])=>v>=0)&&Math.abs(items.reduce((a,b)=>a+b[1],0)-total)<.1;
  let offset=0;
  const arcs=items.map(([,n],i)=>{
    const length=100*n/total;
    const arc=`<circle pathLength="100" cx="60" cy="60" r="51" fill="none" stroke="${colors[i%6]}" stroke-width="13" stroke-dasharray="${length} 100" stroke-dashoffset="${-offset}"/>`;
    offset+=length;
    return arc;
  });
  return `<div class="p-panel p-mix"><div class="p-btw">${title}${segment('group',{market:'시장별',stock:'종목별'},state.group)}</div>
    ${useRing?`<div class="p-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${arcs.join('')}</g></svg><div><small>조회 평가액</small><b>${won(total,false)}</b></div></div>`:'<small>비중 확인 대기</small>'}
    <div class="p-parts">${items.map(([key,v],i)=>`<div><span>${swatch(i)}${esc(key)}</span><span>${won(v,false)}</span><b>${useRing?(v*100/total).toFixed(1)+'%':'—'}</b></div>`).join('')}</div></div>`;
}
function table(rows,compare=false,byDay=false) {
  const head=(key,title)=>compare||byDay?title:action('sort',key,title+(key===state.key?(state.order>0?' ↑':' ↓'):' ↕'));
  const ordered=compare||byDay?rows:rows.filter(r=>state.filter==='all'||r.id.startsWith(state.filter+':')).sort((a,b)=>{
    const v=a[state.key],w=b[state.key];
    return finite(v)&&finite(w)?state.order*(v-w):Number(finite(w))-Number(finite(v));
  });
  const group=byDay?'당일 종목별 변화':compare?'같은 기간 비교':'종목별 성과';
  return `<div class="p-panel p-list"><div class="p-btw"><h3>${group} <small>${ordered.length}</small></h3>${compare||byDay?'':segment('filter',{all:'전체',KR:'국내',US:'미국'},state.filter)}</div>
  <div class="p-scroll"><table><thead><tr><th>대상</th>${byDay?'':'<th>평가액 추이</th>'}<th>${head('last','종료 평가액')}</th><th>${head('pnl','기간 손익')}</th><th>${head('rate','수익률')}</th>${byDay?'':compare?'<th>최대 낙폭</th>':'<th>종료 비중</th>'}</tr></thead>
  <tbody>${ordered.map((r,i)=>{
    const p=dataset.book.get(r.id);
    const total=dataset.days[dataset.at.get(r.to)]?.account.assetsKrw;
    const tag=p?`${esc(p.symbol)} · ${p.market==='KR'?'국내':'미국'}${finite(r.quantity)?' · '+r.quantity+'주':''}`:'확인 명세 기준';
    const weight=total>0&&finite(r.last)&&r.last<=total?(r.last/total*100).toFixed(1)+'%':'—';
    return `<tr class="${r.id===state.id?'p-active':''}"><td>${action(byDay?'daily':'detail',r.id,`${compare?swatch(i):''}<span>${label(r.id)}<small>${tag}</small></span>`)}</td>
    ${byDay?'':'<td>'+spark(r)+'</td>'}<td>${won(r.last,false)}</td>
    <td>${r.reason?`<span title="${esc(r.reason)}">보류</span>`:ink(r.pnl,won(r.pnl))}</td><td>${ink(r.rate,pct(r.rate))}</td>
    ${byDay?'':`<td>${compare?pct(r.drawdown):weight}</td>`}</tr>`;
  }).join('')}</tbody></table></div>${ordered.length?'':'<small>조회 기간에 종목 이력이 없습니다.</small>'}
  <small>종목은 비용 전 손익${compare?' · 전체 계좌는 순손익':''} · 보류 이유와 계산 가능한 구간은 대상 이름을 선택해 확인하세요.</small></div>`;
}
function overview(r,stocks,home) {
  const account=r.id===ACCOUNT;
  const key=home?'value':state.metric||(r.reason?'value':r.rateReason?'pnl':'rate');
  const tracks=[{series:r.series,title:names(r.id)}];
  const ref=state.idx&&key==='rate';
  let extra='';
  if(ref){
    const series=benchmark(dataset,state.idx,r.from,r.to);
    tracks.push({series,index:true,title:state.idx==='SP500'?'S&P 500':'KOSPI'});
    const other=series.at(-1)?.rate;
    extra=finite(other)&&finite(r.rate)?`<small>지수 대비 ${ink(r.rate-other,pct(r.rate-other)+'p')} · 지수는 현지 종가 기준</small>`:'<small>같은 기간의 시작·종료 지수 또는 수익률 확인 대기</small>';
  }
  const title=account?'조회 평가액':'종목 평가액';
  const summary=`<div class="p-kpi">${kpi(title,won(r.last,false))}${kpi('평가액 변동',won(r.delta),tone(r.delta))}${kpi(account?'순손익':'비용 전 손익',r.reason?'보류':won(r.pnl),tone(r.pnl))}${kpi(account?'순수익률':'비용 전 수익률',r.rateReason?'보류':pct(r.rate),tone(r.rate))}</div>`;
  const controls=`<div class="p-btw">${segment('metric',metrics,key)}
    <label>비교 지수 <select data-p="idx" aria-label="비교 지수">${['','KOSPI','SP500'].map(v=>`<option value="${v}" ${state.idx===v?'selected':''}>${v==='SP500'?'S&P 500':v||'없음'}</option>`).join('')}</select></label></div>`;
  const main=`<div class="p-panel p-main">${home?`<div class="p-btw"><h3>계좌 평가액</h3>${action('detail',ACCOUNT,'성과 분석 ↗')}</div>`:controls}
    ${summary}<div class="p-chart"></div>${extra}<small>${r.partial?'오늘 집계 중 · ':''}평가액 변동에는 ${account?'입출금과 환율':'매매 수량과 환율'} 변화가 포함됩니다.</small>${home?'':note(r)}</div>`;
  return {tracks,key,html:home?main:`<div class="p-duo">${main}${allocation(dataset.days[dataset.at.get(state.to)])}</div>${sourcePanel(r)}${table(stocks)}`};
}
function comparison(rows) {
  const picks=state.picks.map(i=>rows.find(r=>r.id===i)).filter(Boolean);
  const key=state.metric||'rate';
  const controls=rows.map(r=>{
    const i=state.picks.indexOf(r.id);
    return action('toggle',r.id,(i>=0?swatch(i):'+ ')+label(r.id),i>=0,`aria-pressed="${i>=0}" ${i<0&&picks.length===4||i>=0&&picks.length===1?'disabled':''}`);
  }).join('');
  return {key,tracks:picks.map(r=>({series:r.series,title:names(r.id)})),html:`<div class="p-panel"><div class="p-btw"><h3>비교 대상 <small>${picks.length} / 4</small></h3>${segment('metric',metrics,key)}</div>
   <div class="p-row">${controls}</div><div class="p-chart"></div><small>일별 확인값만 그립니다. 명세·잔고가 부족하면 평가액 탭에서 기록을 확인하세요.</small></div>${table(picks,true)}`};
}

function calendar() {
  const {month,id,day}=state;
  const noNet=id===ACCOUNT&&!dataset.days.some(d=>finite(d.account.pnlKrw));
  const key=state.metric==='delta'||(noNet&&state.metric!=='pnl')?'delta':'pnl';
  const year=month.slice(0,4), first=month+'-01';
  const sums=Array.from({length:12},(_,i)=>{
    const m=year+'-'+String(i+1).padStart(2,'0');
    return {m,r:measure(dataset,id,...monthBounds(dataset,m))};
  });
  const max=Math.max(1,...sums.map(({r})=>Math.abs(r[key]||0)));
  const options=sums.map(({m,r},i)=>{
    const n=r[key];
    const size=finite(n)?Math.abs(n/max*23):0;
    return action('month',m,`<svg viewBox="0 0 20 52" width="20" height="52"><path d="M0 26H20" stroke="var(--muted)"/><rect x="3" width="14" rx="2" fill="${n>=0?'var(--up)':'var(--down)'}" y="${n>0?26-size:26}" height="${size}"/></svg><span>${i+1}월</span><small class="${tone(n)}">${compact(n)}</small>`,m===month,`title="${m} · ${won(n)}" ${m<dataset.first.slice(0,7)||m>dataset.last.slice(0,7)?'disabled':''}`);
  }).join('');
  const total=sums.find(s=>s.m===month).r;
  const offset=new Date(first).getUTCDay();
  const cells=Array.from({length:new Date(dayBefore(shiftMonth(first,1))).getUTCDate()},(_,i)=>{
    const d=month+'-'+String(i+1).padStart(2,'0'),r=measure(dataset,id,dayBefore(d),d);
    const n=r[key],text=finite(n)?compact(n):dataset.at.has(d)?'보류':'—';
    return action('day',d,`<span>${i+1}</span><b class="${tone(n)}">${text}</b>`,d===day,
      `title="${esc(d+' · '+(finite(n)?won(n):r.reason))}" ${dataset.at.has(d)?'':'disabled'}`);
  }).join('');
  const daily=measure(dataset,id,dayBefore(day),day);
  const rows=[...dataset.book.keys()].map(k=>measure(dataset,k,dayBefore(day),day)).filter(r=>finite(r.first)||finite(r.last)||dataset.days[dataset.at.get(day)]?.byId.has(r.id));
  const skip=(direction,icon)=>{
    const m=shiftMonth(first,direction).slice(0,7);
    return action('month',m,icon,false,`aria-label="${direction<0?'이전':'다음'} 월" ${m<dataset.first.slice(0,7)||m>dataset.last.slice(0,7)?'disabled':''}`);
  };
  return {html:`<div class="p-panel"><div class="p-btw"><div class="p-row">${pick(id)}<h3>${year}년</h3></div>${segment('metric',{pnl:id===ACCOUNT?'순손익':'비용 전 손익',delta:'평가액 변동'},key)}</div>
    <div class="p-months">${options}</div><small>첫 달은 전월 말 기록이 있어야 집계됩니다. 막대 단위는 원입니다.</small></div>
    <div class="p-cal"><div class="p-panel"><div class="p-btw"><div class="p-row">${skip(-1,'‹')}<h3>${month}</h3>${skip(1,'›')}</div>${ink(total[key],won(total[key]))}</div>
    <div class="p-days">${[...'일월화수목금토'].map(d=>'<small>'+d+'</small>').join('')}${'<span></span>'.repeat(offset)}${cells}</div>
    <div class="p-btw"><small>진행 중인 날짜는 잠정값입니다.</small>${action('monthView',month,'이달의 추이 ↗')}</div></div>
    <div class="p-stack"><div class="p-panel"><h3>${day} · ${label(id)}</h3>
    <div class="p-kpi">${kpi(metrics[key],won(daily[key]),tone(daily[key]))}${kpi('수익률',pct(daily.rate),tone(daily.rate))}</div>${note(daily)}</div>${table(rows,false,true)}</div></div>`};
}
function compact(n){
  if(!finite(n))return '—';
  if(Math.abs(n)>=1e8)return sign(n)+(n/1e8).toFixed(1)+'억';
  if(Math.abs(n)>=10000)return sign(n)+(n/10000).toFixed(Math.abs(n)>=1e6?0:1)+'만';
  if(Math.abs(n)<1&&n!==0)return n>0?'+<1':'−<1';
  return sign(n)+number.format(Math.round(n));
}
function render(){
  observer?.disconnect();
  const {root,tab}=view;
  if(!dataset?.days.length){
    root.innerHTML=`<div class="pf"><div class="p-panel">일별 평가 기록을 기다리고 있습니다. ${action('reload','','다시 조회')}</div></div>`;
    return;
  }
  const home=tab==='home', cal=tab==='profitCalendar', compare=tab==='compare';
  const {id,from,to}=state;
  const stockIds=[...dataset.book.keys()];
  const rows=cal?[]:[ACCOUNT,...(home?[]:stockIds)].map(k=>measure(dataset,k,from,to));
  const content=cal?calendar():compare?comparison(rows):overview(rows.find(r=>r.id===(home?ACCOUNT:id)),rows.slice(1),home);
  const meta=dataset.days[dataset.at.get(cal?state.day:to)];
  const stamp=meta?.at?new Date(meta.at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}):'미확인';
  const help=`<div class="p-btw"><small>${home?from+' ~ '+to+' · ':''}잔고 기준 ${esc(stamp)} KST</small><span data-sync></span>${home?'':action('reload','','다시 조회')}</div>`;
  root.innerHTML=`<div class="pf"><div class="p-stack">${home||cal?'':`<div class="p-btw">${compare?'':pick(id)}${dates()}</div>`}
    ${content.html}${help}
    ${home?'':`<details class="p-panel p-method"><summary>계산 기준 · 보유 기록 ${dataset.first} ~ ${dataset.last}</summary>
      <p>한국 시간 각 날짜의 마지막 잔고를 비교합니다. 조회 평가액은 원화·달러 예수금과 주식을 당시 환율로 합친 금액입니다. 손익이 보류돼도 두 날짜의 평가액이 있으면 차이를 표시합니다.</p>
      <p>계좌 순손익은 양 끝 명세의 순자산 차이에서 외부 순입금을 빼며, 수익률은 입출금 시점을 조정한 일별 수익률을 연결합니다. 종목은 기말 평가액에 매도 대금을 더하고 기초 평가액과 매수 대금을 뺀 뒤 기초 평가액과 매수 대금의 합으로 나눕니다. 비용·배당은 제외합니다.</p>
      <p>종목별 비용 전 성과의 합계와 전체 계좌 순손익은 기준이 다릅니다. 종료 비중은 해당 날짜의 조회 평가액을 기준으로 합니다. 누락된 날은 선을 끊고 미확인 금액은 — 로 표시합니다.</p>
      <div class="p-row">${action('go','assets','보유 자산')}${view.owner?action('go','evaluations','AI 판단 평가'):''}${view.owner&&view.snapshot?.mode!=='live'?action('go','strategyPerformance','AI 전략 성과'):''}</div></details>`}
  </div></div>`;
  if(content.tracks) {
    const el=root.querySelector('.p-chart');
    let width=0;
    const draw=()=>{if(el.isConnected&&el.clientWidth!==width){width=el.clientWidth;chart(el,content.tracks,content.key,home);}};
    draw();
    observer=new ResizeObserver(draw);
    observer.observe(el);
  }
  if(!home)view.range?.({from,to,...scope(id)});
  if(view.refreshFailed)refreshStatus(true);
}
function handle(key,v){
  let target;
  switch(key){
    case 'reload': return load();
    case 'checkDay':
      if(!dataset.at.has(v))return;
      state.checkDay=v;
      state.proof=!!view.root.querySelector('[data-proof][open]');
      render();
      view.root.querySelector('[data-p="checkDay"]')?.focus({preventScroll:true});
      return;
    case 'go':return view.navigate(v,v==='statement'&&state.checkDay>=state.from&&state.checkDay<=state.to?
      {day:state.checkDay}:scope(state.id));
    case 'month': {
      state.month=v;
      const last=monthBounds(dataset,v)[1];
      state.day=last;
      break;
    }
    case 'monthView':{
      const [a,b]=monthBounds(dataset,v);
      setPeriod(a<dataset.first?dataset.first:a,b);
      target='portfolio';break;
    }
    case 'day': state.day=v;break;
    case 'preset':selectPreset(v);break;
    case 'span':{
      const span=recentWindow(dataset,v);if(!span)return;
      setPeriod(...span);state.metric='rate';target='portfolio';break;
    }
    case 'detail':
    case 'daily':
    case 'pick':
      selectId(v);state.metric='';
      if(key==='daily'&&state.day>dataset.first)setPeriod(dayBefore(state.day),state.day);
      if(key!=='pick')target='portfolio';
      break;
    case 'sort':state.order=state.key===v?-state.order:-1;state.key=v;break;
    case 'toggle':
      state.picks=state.picks.includes(v)?state.picks.filter(k=>k!==v):[...state.picks,v];break;
    case 'idx':state.idx=v;state.metric='rate';break;
    case 'metric':case 'filter':case 'group':state[key]=v;break;
    default:return;
  }
  if(target&&view.tab!==target){
    view.range?.({from:state.from,to:state.to,...scope(state.id)});
    return view.navigate(target,scope(state.id));
  }
  render();
  if(target)view.root.scrollIntoView({block:'start'});
}
function display(){
  if(dataset.days.length){
    const {first,last,book}=dataset;
    const {focus,initial}=view;
    if(initial?.from>=first&&initial.to<=last&&initial.from<=initial.to){
      if(initial.from!==state.from||initial.to!==state.to)setPeriod(initial.from,initial.to);
    }
    else if(!state.from||state.from<first||state.to>last)selectPreset(preset(last,'week')>=first?'week':'all');
    else if(state.interval&&state.to!==last)selectPreset(state.interval);
    view.initial=null;
    const key=focus?.symbol?focus.market+':'+focus.symbol:null;
    if(view.tab==='home'||key||focus?.symbol===''){
      if(state.id!==(key||ACCOUNT))state.metric='';
      state.id=key||ACCOUNT;
    }
    view.focus=null;
    if(state.id!==ACCOUNT&&!book.has(state.id)){
      const unavailable=state.id;
      state.id=ACCOUNT;
      view.root.innerHTML=`<div class="pf"><div class="p-panel">${esc(unavailable)} · 보유·체결 이력이 없습니다. ${action('detail',ACCOUNT,'전체 계좌 열기')}</div></div>`;
      return;
    }
    state.picks=state.picks.filter(k=>k===ACCOUNT||book.has(k));
    if(!state.picks.length)state.picks=[ACCOUNT,...book.keys()].slice(0,4);
    selectId(state.id);
  }
  render();
}
function refreshStatus(failed=false){
  view.refreshFailed=failed;
  const root=view.root;
  root.querySelector('[data-refresh-status]')?.remove();
  if(!dataset)return;
  const time=new Date(fetched).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false});
  const note=document.createElement('small');
  note.dataset.refreshStatus='';
  note.setAttribute('role',failed?'alert':'status');
  note.textContent=time+' KST 조회값 · '+(failed?'갱신 실패, 이전 자료 표시 중':'최신 자료 확인 중');
  if(failed){
    const button=document.createElement('button');
    button.type='button';button.dataset.p='reload';button.textContent='다시 조회';
    note.append(' ',button);
  }
  (root.querySelector('[data-sync]')??root).append(note);
}
async function load(){
  if(!view||busy)return;
  const id=generation;
  busy=true;
  try{
    if(dataset)refreshStatus();
    const raw=await view.request('/api/performance');
    if(id!==generation)return;
    // Never erase the period being entered when a background response arrives.
    if(dataset&&view.root.querySelector('.p-dates[open]')){
      view.root.querySelector('[data-refresh-status]')?.remove();
      return;
    }
    dataset=prepare(raw);fetched=Date.now();
    display();
  }catch(error){
    if(id!==generation)return;
    if(dataset && (!error?.status||error.status>=500||error.status===429))return refreshStatus(true);
    observer?.disconnect();
    dataset=null;fetched=0;state=empty();
    view.root.innerHTML=`<div class="pf"><div class="p-panel" role="alert">기간별 성과를 조회할 수 없습니다. ${action('reload','','다시 조회')}</div></div>`;
  }finally{if(id===generation)busy=false;}
}
function leave(){
  generation++;busy=false;observer?.disconnect();
  if(view){
    view.root.onclick=view.root.onchange=view.root.onsubmit=null;
    view.root.replaceChildren();view=null;
  }
}
function open(options){
  leave();
  const scope=[options.snapshot?.mode,options.owner===true].join('/');
  if(scope!==cacheScope){dataset=null;state=empty();fetched=0;cacheScope=scope;}
  const root=options.root||document.getElementById('performance');
  view={...options,root};
  root.onclick=e=>{const b=e.target.closest('button[data-p]');if(b&&!b.disabled)handle(b.dataset.p,b.dataset.v);};
  root.onchange=e=>{const s=e.target;if(s.matches('select[data-p]'))handle(s.dataset.p,s.value);};
  root.onsubmit=e=>{
    e.preventDefault();
    const form=e.target, a=form.elements.from.value,b=form.elements.to.value;
    if(!dataset.at.has(a)||!dataset.at.has(b)||a>b){
      form.querySelector('small').textContent='기록 범위 안에서 시작일과 종료일을 확인해 주세요.';return;
    }
    setPeriod(a,b);render();
  };
  if(dataset){
    display();
    if(options.revalidate||Date.now()-fetched>=30000)return load();
    return;
  }
  root.innerHTML='<div class="pf"><div class="p-panel" role="status">일별 성과를 조회하고 있습니다.</div></div>';
  return load();
}
export const performanceView={
  open,leave,
  home(root,snapshot,options){return open({...options,tab:'home',root,snapshot});},
  sync(){if(view&&Date.now()-fetched>=60000&&!view.root.querySelector('.p-dates[open]')&&!view.root.contains(document.activeElement))return load();},
  refresh:load,
  reset(){leave();dataset=null;fetched=0;cacheScope=undefined;state=empty();}
};
