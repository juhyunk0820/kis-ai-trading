import type { Currency, Market } from './kis/types.ts';
import { number as amount } from './kis/http.ts';
import type {AssetAllocation, AssetGroup, AssetItem} from './asset-allocation-types.ts';

type Position = {
  market: Market; symbol: string; name?: string; quantity: number;
  marketValue?: number | null; valueKrw?: number | null;
};
type Valuation = {
  holdings: Position[]; fx?: string | number | null; cash_krw?: string | number | null;
  account_details?: {
    cash?: Partial<Record<Currency, number | null>>;
    overseasSecuritiesKrw?: number | null;
  } | null;
};

function group(label: string, currency: Currency, items: AssetItem[], positionsComplete = true): AssetGroup {
  // A pie represents non-negative parts of one known total. Keep signed or missing amounts in the list.
  const complete = positionsComplete && items.every(item =>
    item.amount !== null && item.amount >= 0 && (item.kind !== 'stock' || (item.quantity !== null && item.quantity >= 0)));
  const total = complete ? amount(items.reduce((sum, item) => sum + item.amount!, 0)) : null;
  return {
    label, currency, total,
    items: items.map(item => ({...item, weightPct: total !== null && total > 0 ? item.amount! / total * 100 : null})),
  };
}
function cashItem(id: string, label: string, value: number | null): AssetItem {
  return {id, kind:'cash', label, market:null, symbol:null, quantity:null, amount:value, weightPct:null};
}

/** Values come from one broker balance snapshot. Buying power and historical quotes are different measures. */
export function assetAllocation(v?: Valuation | null): AssetAllocation {
  if (!v || !Array.isArray(v.holdings)) return {scope:'unavailable', groups:[], notice:'계좌의 예수금과 보유 종목 조회를 기다리고 있습니다.'};
  const rate = amount(v.fx);
  const fx = rate !== null && rate > 0 ? rate : null;
  const toKrw = (usd: number | null) => usd === 0 ? 0 : (usd !== null && fx !== null ? amount(usd * fx) : null);
  const krw = amount(v.account_details?.cash?.KRW);
  const usd = amount(v.account_details?.cash?.USD);
  const positions = v.holdings.filter(h => h.quantity !== 0).map(h => {
    const isUs = h.market === 'US';
    const reportedValue = amount(h.marketValue);
    const recordedWon = amount(h.valueKrw);
    const native = reportedValue ?? (isUs ? (recordedWon !== null && fx !== null ? amount(recordedWon / fx) : null) : recordedWon);
    // Older records can contain only a converted value. For newer records use the native amount and valid rate.
    const won = native === null ? recordedWon : isUs ? toKrw(native) : native;
    const item: AssetItem = {id:h.market+':'+h.symbol, kind:'stock', label:h.name || h.symbol, market:h.market,
      symbol:h.symbol, quantity:amount(h.quantity), amount:native, weightPct:null};
    return {item, won};
  });
  // A positive overseas settlement valuation with no itemized positions still needs reconciliation.
  const overseasComplete = !(Number(v.account_details?.overseasSecuritiesKrw) > 0) || positions.some(p => p.item.market === 'US');
  const wonCash = cashItem('cash:KRW','원화 예수금',krw);
  const dollarCash = cashItem('cash:USD','달러 예수금',usd);
  // Prior snapshots (including the original fixture) stored only the combined KRW equivalent.
  const legacyCash = !v.account_details?.cash ? amount(v.cash_krw) : null;
  const cash = legacyCash !== null ? [cashItem('cash:all','예수금 (원화 환산)',legacyCash)] :
    [wonCash,{...dollarCash,amount:toKrw(usd)}];
  const combined = group('국내·미국 자산','KRW',[...cash,...positions.map(p=>({...p.item,amount:p.won}))],overseasComplete);
  if (combined.total !== null) return {scope:'combined', groups:[combined], notice:'원화로 환산한 예수금과 주식 평가액 합계 기준입니다.'};
  if (legacyCash !== null) return {scope:'combined', groups:[combined], notice:'이 기록의 예수금은 원화 환산 합계입니다. 비중 산정에는 모든 항목의 0 이상 평가액이 필요합니다.'};

  const stocks = positions.map(p=>p.item);
  const groups = [
    group('원화 자산','KRW',[wonCash,...stocks.filter(i=>i.market==='KR')]),
    group('달러 자산','USD',[dollarCash,...stocks.filter(i=>i.market==='US')],overseasComplete),
  ];
  const reasons: string[] = [];
  if (krw === null || usd === null) reasons.push([krw === null && '원화',usd === null && '달러'].filter(Boolean).join('·')+' 예수금 미확인');
  if (stocks.some(i=>i.amount===null)) reasons.push('일부 종목 평가액 미확인');
  if (!overseasComplete) reasons.push('해외 평가액과 보유 종목 대사 대기');
  if (fx === null && ((usd !== null && usd !== 0) || positions.some(p => p.item.market==='US' && p.won===null))) reasons.push('환율 미확인');
  if (groups.some(g=>g.items.some(i=>(i.amount ?? 0)<0 || (i.quantity ?? 0)<0))) reasons.push('음수 잔액 포함');
  return {scope:'byCurrency',groups,notice:[...reasons,'비중은 같은 통화의 예수금과 보유 주식 평가액 합계 기준입니다.'].join(' · ')};
}
