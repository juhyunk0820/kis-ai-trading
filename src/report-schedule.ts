import { marketClock } from './market-calendar.ts';

export const dailySchedule = [
  { kind: 'market_brief', time: '08:30', title: '장전 시장 보고서' },
  { kind: 'trade_review', time: '18:00', title: '매매 결과 보고서' },
  { kind: 'portfolio_review', time: '18:00', title: '전체 포트폴리오 평가서' },
] as const;
const dayNames = ['', '월', '화', '수', '목', '금', '토', '일'];
/** ISO weekdays (1=월 … 7=일); empty means weekdays. Used for the owner's report schedules (src/report-plans.ts). */
export const weekdayText = (w: number[]) =>
  !w.length || w.join() === '1,2,3,4,5' ? '평일' : w.length === 7 ? '매일' : w.map((d) => dayNames[d]).join('·') + '요일';
export const scheduleText = (s: { time: string; weekdays: number[]; title: string }) => weekdayText(s.weekdays) + ' ' + s.time + ' KST · ' + s.title;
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
