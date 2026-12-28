import type {PortfolioInput} from './evaluation-portfolio.ts';

export type Statement = {
  navKrw:number; feesKrw:number; taxKrw:number; outstandingKrw:number;
  depositKrw:number; withdrawalKrw:number; timing:'none'|'end'|'intraday';
  usdExposure:boolean; fx:number|null;
};
export type Review = Statement & {revision:number;reviewedAt:string};
export class StatementError extends Error {}
type Day=PortfolioInput[number];
function amount(value:unknown) {
  if(typeof value!=='number'||!Number.isFinite(value)||value<0||
     !Number.isSafeInteger(Math.round(value*100))||Math.round(value*100)/100!==value)
    throw new StatementError('원화 금액은 공란 없이 0 이상, 소수 둘째 자리까지 입력하세요.');
  return value;
}
export const cents=(n:number)=>Math.round(n*100);

// Confirmation is against one exact broker valuation. A statement can fill
// missing values but cannot override an observed account total or FX rate.
export function parseReview(input:Record<string,unknown>,raw:Day):Statement {
  const navKrw=amount(input.navKrw),feesKrw=amount(input.feesKrw),taxKrw=amount(input.taxKrw);
  const outstandingKrw=amount(input.outstandingKrw),depositKrw=amount(input.depositKrw),withdrawalKrw=amount(input.withdrawalKrw);
  if(navKrw<=outstandingKrw||(raw.navKrw!==null&&navKrw!==raw.navKrw))
    throw new StatementError('증권사 순자산과 미반영 비용 잔액을 확인하세요.');
  const {timing,fx,usdExposure}=input;
  if((timing!=='none'&&timing!=='end'&&timing!=='intraday')||
    ((depositKrw===0&&withdrawalKrw===0)!==(timing==='none')))
    throw new StatementError('입금과 출금 각각의 금액 및 시점을 확인하세요. 내부 환전은 제외합니다.');
  if(typeof usdExposure!=='boolean'||(raw.usdExposure!==null&&usdExposure!==raw.usdExposure))
    throw new StatementError('달러 자산 보유 여부가 계좌 평가와 다릅니다.');
  if(!usdExposure&&fx!==null)throw new StatementError('달러 자산이 없는 날에는 환율을 비워 두세요.');
  if(usdExposure&&(typeof fx!=='number'||!Number.isFinite(fx)||fx<=0||
    !Number.isSafeInteger(Math.round(fx*1e6))||Math.round(fx*1e6)/1e6!==fx||(raw.fx!==null&&raw.fx!==fx)))
    throw new StatementError('해당 시각의 KIS 원·달러 환율을 소수 여섯째 자리까지 확인하세요.');
  return {navKrw,feesKrw,taxKrw,outstandingKrw,depositKrw,withdrawalKrw,timing,usdExposure,fx:fx as number|null};
}

export function applyReview(raw:Day,r:Review):Day {
  // Outstanding is a balance at this instant, not a daily charge. Once the
  // broker settles it, both gross NAV and this balance fall by the same amount.
  return {...raw,review:r,navKrw:(cents(r.navKrw)-cents(r.outstandingKrw))/100,
    externalKrw:(cents(r.depositKrw)-cents(r.withdrawalKrw))/100,
    flowAtEnd:r.timing!=='intraday',costsIncluded:true,usdExposure:r.usdExposure,
    fx:r.fx,fxSource:r.usdExposure?'KIS':null};
}
