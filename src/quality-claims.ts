// Inspect only the rows actually supplied to this response. Never turn an article,
// a previous assistant answer or a numeric substring of an ID into a ledger entry.
type Evidence = {id:string; label:string; data?:unknown};
type Row = Record<string,unknown>;
const record = (v:unknown):v is Row => !!v && typeof v==='object' && !Array.isArray(v);
function usable(v:unknown) {
  return v!=null && !(record(v) && (v.error || v.ok===false || v.truncated || v.delivered===false ||
    v.allowed===false || v.withdrawn || v.revoked || v.status==='error'));
}
function rows(v:unknown,depth=0):Row[] {
  if (!usable(v) || depth>6) return [];
  if (Array.isArray(v)) return v.flatMap(x=>rows(x,depth+1));
  if (!record(v)) return [];
  const nested=['result','orders','order','records','items','rows','holdings','valuation','portfolio','quote','data','knownThen'];
  return [v,...nested.flatMap(k => rows(v[k],depth+1))];
}
const number = (s:string) => Number(s.replaceAll(',',''));
const moneyPattern = /(?:\$|USD\s*|KRW\s*|₩)\s*([+-]?[\d,]+(?:\.\d+)?)|([+-]?[\d,]+(?:\.\d+)?)\s*(?:만|억)?(?:원|달러|USD|KRW)/gi;
function moneyMatches(line:string,values:Row[]) {
  for (const m of line.matchAll(moneyPattern)) {
    const amount=number(m[1]??m[2])*(m[0].includes('만')?10000:m[0].includes('억')?100000000:1);
    const currency=/원|₩|KRW/i.test(m[0])?'KRW':'USD';
    const context=line.slice(Math.max(0,m.index-16),m.index);
    const keys=/예수금|현금/.test(context)?['cashKrw','cashUsd','cash']:
      /순자산|평가액|평가금/.test(context)?['navKrw','navUsd','value','valueKrw','valueUsd']:
      /손익/.test(context)?['realizedGross','realizedBeforeCosts']:
      /체결대금|체결금액/.test(context)?['filledAmount']:
      /체결가/.test(context)?['averageFill','avg']:
      ['price','amount','limit','averageFill','filledAmount','realizedGross','navKrw','cashKrw','cashUsd','valueKrw','valueUsd'];
    if (!values.some(row=>keys.some(k=>{
      const unit=k.endsWith('Krw')?'KRW':k.endsWith('Usd')?'USD':row.currency??(row.market==='KR'?'KRW':row.market==='US'?'USD':null);
      return unit===currency && typeof row[k]==='number' && row[k]===amount;
    }))) return false;
  }
  return true;
}

function checkOrder(line:string,values:Row[]) {
  const shares=[...line.matchAll(/([\d,]+)\s*주(?!문|간|일|년|차)/g)];
  const fill=/체결|잔량|잔여|취소/.test(line);
  if (!fill && !shares.length) return 'ok';
  if (!shares.length && !/전량|부분\s*체결|체결(?:됐|되었|입니다|됨|된)|취소(?:됐|되었|됨)/.test(line) &&
    /미확인|알 수 없|확인(?:할 수 없| 불가| 필요|되지 않)|확인해|여부|가능성|조건|방법|경우/.test(line)) return 'ok';
  if (!fill && !/주문|매수|매도|접수|보유/.test(line)) return 'ok';
  if (!fill && !/주문|접수|보유/.test(line) && /예시|승인|입력|요청|제안|카드|가능/.test(line)) return 'ok';
  if (!fill && /보유/.test(line)) {
    return shares.every(m=>values.some(v=>v.quantity===number(m[1]) && !('filled' in v)))?'ok':'unsupported';
  }
  const orders=values.filter(r=>Number.isSafeInteger(r.quantity) && Number.isSafeInteger(r.filled));
  if (orders.length!==1) return 'unsupported';
  const o=orders[0],q=Number(o.quantity),f=Number(o.filled);
  if (q<1 || f<0 || f>q || /^(unknown|uncertain|sending|not_sent|rejected|pending)$/.test(String(o.status)) ||
    (o.status==='filled' && f!==q) || (o.status==='partial' && (f===0 || f===q))) return 'unsupported';
  if ((/매수/.test(line)&&o.side==='sell')||(/매도/.test(line)&&o.side==='buy')) return 'unsupported';
  if (/취소/.test(line)&&o.status!=='cancelled'&&!/취소.{0,4}미확인/.test(line)) return 'unsupported';
  const summary=q+'주 중 '+f+'주 체결'+(o.status==='cancelled'?' · 잔여 취소 확인':'');
  if (/전량\s*체결|모두\s*체결|체결\s*완료/.test(line) && f!==q) return summary;
  if (/부분\s*체결/.test(line) && (f===0 || f===q)) return summary;
  if (/체결(?:이|은)?\s*(?:되지 않|없|안 됐)|전량\s*미체결/.test(line) && f!==0) return summary;
  if (/미체결/.test(line) && (f===q || (!shares.length && f!==0))) return summary;
  if (!shares.length && /체결(?:됐|되었|입니다|됨|된)/.test(line) && f===0) return summary;
  for (const m of shares) {
    const left=line.slice(0,m.index),right=line.slice(m.index+m[0].length);
    const expected=/(잔량|잔여|미체결)(?:은|는|이|가)?\s*[:=]?\s*$/.test(left)||/^\s*미체결/.test(right)?q-f:
      /^\s*(중|가운데|주문|접수)/.test(right)||/\/\s*$/.test(left)?q:
      /체결\s*(?:량|수량)?(?:은|는|이|가)?\s*[:=]?\s*$/.test(left)||/^\s*(?:가|이|만|를|을)?\s*체결/.test(right)||/주\s*중\s*$/.test(left)?f:q;
    if (number(m[1])!==expected) return fill?summary:'unsupported';
  }
  const ratio=line.match(/([\d,]+)\s*\/\s*([\d,]+)\s*주/);
  if (ratio && (number(ratio[1])!==f||number(ratio[2])!==q)) return summary;
  return 'ok';
}

export function inspectClaims(answer:string,ids:string[],available:Evidence[]) {
  const issues = new Set<string>();
  const valid = [...new Set(ids)].filter(id=>{
    const matches=available.filter(s=>s.id===id);
    if (typeof id==='string' && matches.length===1 && usable(matches[0].data)) return true;
    issues.add('invalid_source');
    return false;
  });
  const selected=valid.map(id=>available.find(s=>s.id===id)!);
  const checked=answer.split(/(\n+|(?<=[.!?。])\s+)/).map(sentence=>{
    if (!sentence.trim()) return sentence;
    const line=sentence.replace(/[*_`]/g,'');
    const refs=[...line.matchAll(/\bT-\d+\b|\[([A-Za-z][\w-]*-\d+|portfolio|screen)\](?!\()/g)].map(m=>m[1]??m[0]);
    const unknown=()=> '확인 불가 · 인용한 자료로 이 내용을 확인할 수 없습니다.';
    if (refs.some(ref=>!valid.includes(ref))) { issues.add('invalid_citation'); return unknown(); }
    const cited=selected.filter(s=>!refs.length||refs.includes(s.id));
    const data=cited.flatMap(s=>rows(s.data));
    const symbols=[...line.matchAll(/\b([A-Z]{2,6}|\d{6})\b/g)].map(m=>m[1])
      .filter(t=>!['USD','KRW','KST','UTC','KIS','AX','AI','ETF','US','KR'].includes(t));
    const named=data.filter(v=>typeof v.name==='string'&&v.name.length>1&&line.includes(v.name));
    const scoped=symbols.length?data.filter(v=>symbols.includes(String(v.symbol))):named.length?named:data;
    if (!moneyMatches(line,scoped)) { issues.add('amount_or_currency'); return unknown(); }
    const result=checkOrder(line,scoped);
    if (result==='ok') return sentence;
    if (result==='unsupported') { issues.add('unsupported_order'); return unknown(); }
    issues.add('corrected_fill');
    return '원장 확인 · '+result+'.';
  }).join('');
  return {answer:checked,ids:valid,issues:[...issues],corrected:checked!==answer};
}
