// Daily rows are latest observations in Korea time. Each delta belongs to (prior, day].
// No symbol is paired by a display name and no absent holding becomes a zero position.
export const ACCOUNT = '@account';
const valid = Number.isFinite;
const cents = n => Math.round(n * 100);
const dayMillis = 86400000;
export function shiftMonth(iso, months) {
  const date = new Date(iso);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  target.setUTCDate(Math.min(date.getUTCDate(), target.getUTCDate()));
  return target.toISOString().slice(0,10);
}
export function preset(end, name) {
  if (name === 'week') return new Date(Date.parse(end)-7*dayMillis).toISOString().slice(0,10);
  return shiftMonth(end, -Number(name));
}
export function prepare(data) {
  const days=data.days.map(row=>({...row,byId:new Map(row.positions.map(p=>[p.id,p]))}));
  const book=new Map(data.symbols.map(p=>[p.id,p]));
  const at=new Map(days.map((d,i)=>[d.day,i]));
  return {days,book,at,first:days[0]?.day,last:days.at(-1)?.day,asOf:data.asOf};
}
function observation(row,id) {
  if(!row) return null;
  return id === ACCOUNT ? row.account : row.byId.get(id);
}
function value(row,id) {
  const point=observation(row,id);
  return id===ACCOUNT ? point?.assetsKrw ?? null : point?.valueKrw ?? null;
}
export function measure(data,id,from,to) {
  const {days,at}=data;
  const account=id===ACCOUNT;
  let start=at.get(from),end=at.get(to);
  const validRange=start!==undefined && end!==undefined && start<=end;
  const slice=validRange?days.slice(start,end+1):days.filter(d=>d.day>=from&&d.day<=to);
  const open=observation(days[start],id), close=observation(days[end],id);
  let first=value(days[start],id), last=value(days[end],id);
  const next=observation(days[start+1],id);
  if(!account && validRange && start<end && !open && valid(next?.pnlKrw) && next.grossBuysKrw>0)first=0;
  const series=[];
  let net=0,buys=0,sales=0,wealth=1,peak=1,dd=0,flows=0;
  let reason=!validRange?'선택 기간의 시작일 또는 종료일에 평가 기록이 없습니다.':null;
  if(!reason&&!account&&!valid(first))reason='시작일에 확인된 보유 잔고가 없습니다.';
  let previous,rateReason=null;
  for(const row of slice) {
    const point=observation(row,id);
    const initial=row.day===from;
    const amount=initial?first:value(row,id);
    if(!reason&&!initial) {
      const contiguous=previous && Date.parse(row.day)-Date.parse(previous.day)===dayMillis;
      if(!contiguous || !point || !valid(point.pnlKrw) || (!valid(point.returnPct)&&!(account&&point.rateReason)) || point.reason ||
          (account&&!valid(point.externalKrw)) ||
          (!account&&(!valid(point.grossBuysKrw)||!valid(point.grossSalesKrw)))) {
        reason=row.day+' · '+(point?.reason || '연속된 잔고와 입출금 또는 체결 기록을 확인할 수 없습니다.');
      } else {
        net+=cents(point.pnlKrw);
        if(account){
          flows+=cents(point.externalKrw);
          if(!valid(point.returnPct))rateReason??=row.day+' · '+point.rateReason;
          else if(!rateReason)wealth*=1+point.returnPct/100;
        }else{
          buys+=cents(point.grossBuysKrw);
          sales+=cents(point.grossSalesKrw);
          if(cents(first)+buys<=0)reason='수익률 계산에 필요한 투자금이 없습니다.';
          else wealth=1+net/(cents(first)+buys);
        }
        peak=Math.max(peak,wealth);
        dd=Math.min(dd,100*(wealth/peak-1));
      }
    }
    const show=!reason && (!initial || (account ? valid(open?.valueKrw)&&open?.basis==='review' : valid(first)));
    series.push({day:row.day,at:row.at,value:amount,delta:valid(first)&&valid(amount)?(cents(amount)-cents(first))/100:null,
      pnl:show?net/100:null,rate:show&&!rateReason?(wealth-1)*100:null,quantity:point?.quantity??null});
    previous=row;
  }
  if(!reason&&start===end)reason='서로 다른 평가일 2개가 필요합니다.';
  if(!reason && (!valid(open?.valueKrw) && (account||first!==0) || !valid(close?.valueKrw)))reason='시작 또는 종료 평가액이 없습니다.';
  if(!reason && account && (open.basis!=='review'||close.basis!=='review'||days[end].partial))reason='확인된 일별 명세가 필요합니다.';
  if(!reason && account && cents(close.valueKrw)-cents(open.valueKrw)-flows!==net)reason='명세와 일별 순손익의 합계가 일치하지 않습니다.';
  if(!reason&&!account&&Math.abs(cents(last)-cents(first)+sales-buys-net)>1)reason='보유 평가액과 거래금액을 대조해 주세요.';
  if(reason && series.length) { series.at(-1).pnl=null; series.at(-1).rate=null; }
  return {id,from,to,first,last,partial:!!days[end]?.partial,series,reason,
    delta:valid(first)&&valid(last)?(cents(last)-cents(first))/100:null,
    pnl:reason?null:net/100,rateReason,rate:reason||rateReason?null:(wealth-1)*100,drawdown:reason||rateReason?null:dd,
    external:!reason&&account?flows/100:null, buys:!reason&&!account?buys/100:null,
    quantity:close?.quantity??null};
}
export function benchmark(data,key,from,to) {
  const ref=data.days[data.at.get(from)]?.indices?.[key];
  return data.days.filter(d=>d.day>=from&&d.day<=to).map(d=>{
    const v=d.indices?.[key];
    return {day:d.day,rate:valid(v)&&valid(ref)&&v>0&&ref>0?(v/ref-1)*100:null};
  });
}
// A valid sub-window is offered as an explicit action, never substituted for a requested period.
export function recentWindow(data,id) {
  let end=-1,start=-1;
  for(let i=data.days.length-1;i>0;i--){
    const p=observation(data.days[i],id);
    if(valid(p?.pnlKrw)&&valid(p?.returnPct)&&!p?.reason){
      if(end<0)end=i;
      start=i-1;
    }else if(end>=0)break;
  }
  if(end<0)return null;
  const r=measure(data,id,data.days[start].day,data.days[end].day);
  return r.reason?null:[r.from,r.to];
}
export function monthBounds(data,month){
  const a=month+'-01';
  const before=new Date(Date.parse(a)-dayMillis).toISOString().slice(0,10);
  const last=new Date(Date.parse(shiftMonth(a,1))-dayMillis).toISOString().slice(0,10);
  return [before,last>data.last?data.last:last];
}
