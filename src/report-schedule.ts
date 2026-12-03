import { marketClock } from './market-calendar.ts';

export const dailySchedule = [
  { kind: 'market_brief', time: '08:30', title: '장전 시장 보고서' },
  { kind: 'trade_review', time: '18:00', title: '매매 결과 보고서' },
  { kind: 'portfolio_review', time: '18:00', title: '전체 포트폴리오 평가서' },
] as const;
export type DailyReportKind = typeof dailySchedule[number]['kind'];
export type ReportSlot = { id: string; kind: DailyReportKind; day: string; at: Date };
const dayMs = 86_400_000;

/** Return slots after the last checkpoint through the supplied instant, in Korean exchange time. */
export function reportSlotsBetween(after: Date, through: Date): ReportSlot[] {
  if (through <= after) return [];
  const localDay = new Date(after.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const slots: ReportSlot[] = [];
  for (let midnight = Date.parse(localDay + 'T00:00:00+09:00'); midnight <= through.getTime(); midnight += dayMs) {
    const session = marketClock('KR', new Date(midnight + 12 * 3600_000));
    if (!session.open) continue;
    for (const {kind, time} of dailySchedule) {
      const at = new Date(session.date + 'T' + time + ':00+09:00');
      if (at > after && at <= through) slots.push({id: 'R-' + kind + '-' + session.date, kind, day: session.date, at});
    }
  }
  return slots;
}
