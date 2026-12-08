// 보고서 일정: 고정 일정(장전 시장 보고서 08:30, 매매 결과·포트폴리오 평가서 18:00, 장 마감 일지),
// 설정 화면의 추가 평가서 시각(settings.report_times), 그리고 오너가 AX 대화로 만든 요일별 일정(report_schedules).
// 총괄 AI는 reports_schedule로 전체를 보고, 카드로 일정을 더하거나 빼고 보고서를 바로 발행한다.
import { db } from './db.ts';
import { makeReport } from './ax.ts';
import { dailySchedule, scheduleText } from './report-schedule.ts';
import { readReportPolicy } from './report-policy.ts';
import { registerActions, registerTools, AxActionError, type AxAction, type AxTool } from './ax-registry.ts';

export type Focus = 'portfolio' | 'KR' | 'US';
export type ReportSchedule = { id: string; time: string; weekdays: number[]; focus: Focus; title: string };
export const focusName: Record<Focus, string> = { portfolio: '포트폴리오 평가서', KR: '국내 시장 보고서', US: '미국 시장 보고서' };
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export async function listSchedules(): Promise<ReportSchedule[]> {
  return (await db.query(`SELECT id::text,time,weekdays::int[] AS weekdays,focus,title FROM report_schedules ORDER BY time,id`)).rows;
}
export class PlanError extends Error {}
function cleanPlan(raw: { time: string; weekdays?: number[]; focus?: Focus; title?: string }) {
  if (!timePattern.test(raw.time)) throw new PlanError('시각은 한국 시간 HH:mm으로 알려 주세요.');
  const weekdays = [...new Set(raw.weekdays ?? [])].sort();
  if (weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) throw new PlanError('요일은 1(월)부터 7(일)까지입니다.');
  const focus = raw.focus ?? 'portfolio';
  const title = (raw.title?.trim() || focusName[focus]).slice(0, 80);
  return { time: raw.time, weekdays: weekdays.length === 5 && weekdays.join() === '1,2,3,4,5' ? [] : weekdays, focus, title };
}
export async function addSchedule(raw: Parameters<typeof cleanPlan>[0]) {
  const p = cleanPlan(raw);
  const same = (await listSchedules()).find((s) => s.time === p.time && s.focus === p.focus && s.weekdays.join() === p.weekdays.join());
  if (same) throw new PlanError('같은 일정이 이미 있습니다: ' + scheduleText(same));
  const { rows: [row] } = await db.query(`INSERT INTO report_schedules(time,weekdays,focus,title) VALUES($1,$2,$3,$4) RETURNING id::text`,
    [p.time, p.weekdays, p.focus, p.title]);
  await db.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['reports.plan.add', scheduleText(p)]);
  return row.id as string;
}
export async function removeSchedule(id: string) {
  const { rows: [row] } = await db.query('DELETE FROM report_schedules WHERE id=$1 RETURNING time,weekdays::int[] AS weekdays,title', [id]);
  if (!row) throw new PlanError('그 일정은 이미 없습니다.');
  await db.query('INSERT INTO activity(action,detail) VALUES($1,$2)', ['reports.plan.remove', scheduleText(row)]);
}

/** Today's (KST) slots of the owner's schedules that are due by now. */
export function planSlots(plans: ReportSchedule[], now: Date) {
  const local = new Date(now.getTime() + 9 * 3600_000), day = local.toISOString().slice(0, 10), hm = local.toISOString().slice(11, 16);
  const weekday = ((local.getUTCDay() + 6) % 7) + 1;
  return plans
    .filter((p) => (p.weekdays.length ? p.weekdays.includes(weekday) : weekday <= 5) && p.time <= hm)
    .map((p) => ({ id: 'R-SCH-' + p.id + '-' + day, title: day + ' ' + p.time + ' KST ' + p.title, at: new Date(day + 'T' + p.time + ':00+09:00'), focus: p.focus }));
}

const focusField = { type: 'string', enum: ['portfolio', 'KR', 'US'], description: 'portfolio=포트폴리오 평가서, KR=국내 시장 보고서, US=미국 시장 보고서' } as const;
const reportsSchedule: AxTool<Record<string, never>> = {
  name: 'reports_schedule',
  description: '보고서 일정 전체를 돌려줍니다: 고정 일정(장전 시장 보고서, 매매 결과 보고서, 포트폴리오 평가서, 장 마감 일지), 설정의 추가 평가서 시각, 대화로 만든 요일별 일정(id 포함), 정기 보고서 발행 허용 여부.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => {
    const policy = await readReportPolicy();
    const { rows: [s] } = await db.query('SELECT report_times FROM settings');
    return {
      publishing: policy.enabled,
      fixed: [...dailySchedule.map((d) => ({ time: d.time + ' KST (국내 거래일)', title: d.title })), { time: '각 시장 장 마감 뒤', title: '국내·미국장 마감 일지' }],
      extraDailyTimes: s.report_times,
      owned: (await listSchedules()).map((p) => ({ ...p, when: scheduleText(p) })),
    };
  },
};
const scheduleAdd: AxAction<{ time: string; weekdays?: string[]; focus?: Focus; title?: string }> = {
  name: 'report_schedule_add',
  description: '정기 보고서 일정을 더하는 카드입니다. 예: "매주 금요일 18시에 미국 시장 보고서" → time 18:00, weekdays [5], focus US.',
  input: {
    type: 'object',
    properties: {
      time: { type: 'string', pattern: timePattern.source, description: '한국 시간 HH:mm' },
      weekdays: { type: 'array', items: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', '7'] }, maxItems: 7, description: '요일 ISO 번호(1=월 … 7=일). 생략하면 평일' },
      focus: focusField,
      title: { type: 'string', maxLength: 80, description: '보고서 이름. 생략하면 범위 이름' },
    },
    required: ['time'],
    additionalProperties: false,
  },
  moneyMoving: false,
  draft: async (i) => {
    let p;
    try { p = cleanPlan({ ...i, weekdays: i.weekdays?.map(Number) }); } catch (e) { if (e instanceof PlanError) return e.message; throw e; }
    const same = (await listSchedules()).find((s) => s.time === p.time && s.focus === p.focus && s.weekdays.join() === p.weekdays.join());
    if (same) return '같은 일정이 이미 있습니다: ' + scheduleText(same);
    const policy = await readReportPolicy();
    return {
      title: '보고서 일정 추가',
      description: [scheduleText(p), '정해진 시각이 지나면 보고서 AI가 쓰고 보관함에 저장합니다.',
        ...(policy.enabled ? [] : ['지금은 정기 보고서 발행이 꺼져 있어, 켤 때까지 발행하지 않습니다.'])].join('\n'),
      confirmLabel: '승인 · 일정 추가',
    };
  },
  execute: async (i) => {
    try { await addSchedule({ ...i, weekdays: i.weekdays?.map(Number) }); } catch (e) { if (e instanceof PlanError) throw new AxActionError(e.message); throw e; }
    return '보고서 일정을 추가했습니다.';
  },
};
const scheduleRemove: AxAction<{ id: string }> = {
  name: 'report_schedule_remove',
  description: '대화로 만든 정기 보고서 일정 하나를 지우는 카드입니다. id는 reports_schedule의 owned에서 찾습니다. 고정 일정은 지울 수 없습니다.',
  input: { type: 'object', properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,17}$', description: '일정 id' } }, required: ['id'], additionalProperties: false },
  moneyMoving: false,
  draft: async (i) => {
    const p = (await listSchedules()).find((s) => s.id === i.id);
    if (!p) return '그 일정은 없습니다. 보고서 일정을 다시 확인해 주세요.';
    return { title: '보고서 일정 삭제', description: scheduleText(p) + '\n이미 발행된 보고서는 보관함에 남습니다.', confirmLabel: '승인 · 일정 삭제' };
  },
  execute: async (i) => {
    try { await removeSchedule(i.id); } catch (e) { if (e instanceof PlanError) throw new AxActionError(e.message); throw e; }
    return '보고서 일정을 지웠습니다.';
  },
};
const reportPublish: AxAction<{ focus?: Focus }> = {
  name: 'report_publish',
  description: '보고서를 지금 바로 한 번 발행하는 카드입니다(포트폴리오 평가서, 국내·미국 시장 보고서). 보관함에 저장합니다.',
  input: { type: 'object', properties: { focus: focusField }, additionalProperties: false },
  moneyMoving: false,
  draft: async (i) => ({
    title: focusName[i.focus ?? 'portfolio'] + ' 발행',
    description: '보고서 AI가 지금 자료로 ' + focusName[i.focus ?? 'portfolio'] + '를 쓰고 보관함에 저장합니다. 1분쯤 걸릴 수 있습니다.',
    confirmLabel: '승인 · 발행',
  }),
  execute: async (i, ctx) => {
    const focus = i.focus ?? 'portfolio';
    const id = await makeReport('R-AX-' + ctx.cardId, focusName[focus], undefined, focus);
    return focusName[focus] + '를 발행했습니다. 보관함에서 확인하세요. ' + id;
  },
};
registerTools(reportsSchedule);
registerActions(scheduleAdd, scheduleRemove, reportPublish);
