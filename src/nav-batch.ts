import { createHash } from 'node:crypto';
import type { PortfolioInput } from './evaluation-portfolio.ts';
import { parseReview, StatementError } from './nav-review.ts';

export class StaleReview extends Error {}

// Work from the exact same completed, unadjusted KST valuations as the single
// review form. Never let a template cross an account or an existing revision.
export function navTemplate(days:PortfolioInput,scope:string,through:string|null,reviewed:Set<string>) {
  const from = through ? new Date(Date.parse(through)-30*86400_000).toISOString().slice(0,10) : null;
  const rows = days.flatMap((d,i)=>{
    if (!from || !through || d.day<from || d.day>through || reviewed.has(d.day) || !d.valuationAt) return [];
    const row = {
      day:d.day,valuationAt:d.valuationAt,previousAt:days[i-1]?.valuationAt??null,
      navKrw:d.navKrw,usdExposure:d.usdExposure,
      fx:d.usdExposure===true && d.fxSource==='KIS'?d.fx:null
    };
    const key = createHash('sha256').update(JSON.stringify([scope,row,d.fx,d.fxSource])).digest('hex');
    return [{...row,key}];
  });
  return {from,through,rows};
}

export function parseBatch(data:Record<string,unknown>,days:PortfolioInput,template:ReturnType<typeof navTemplate>) {
  const {rows}=data;
  if (data.confirmed!==true || !Array.isArray(rows) || !rows.length || rows.length>31)
    throw new StatementError('증권사 명세와 대조한 1~31개 날짜를 선택하세요.');
  const seen = new Set<string>();
  return rows.map(row=>{
    if (!row || typeof row!=='object' || typeof row.day!=='string' || seen.has(row.day))
      throw new StatementError('명세에는 날짜별로 한 행만 입력하세요.');
    seen.add(row.day);
    const item = template.rows.find(x=>x.day===row.day);
    if (!item || row.key!==item.key || row.valuationAt!==item.valuationAt ||
        row.previousAt!==item.previousAt || row.expectedRevision!==0) throw new StaleReview();
    try {
      const statement=parseReview(row,days.find(x=>x.day===item.day)!);
      return {...item,statement};
    } catch (error) {
      if (error instanceof StatementError) throw new StatementError(row.day+' · '+error.message);
      throw error;
    }
  });
}
