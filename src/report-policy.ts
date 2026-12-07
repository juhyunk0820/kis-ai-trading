import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { dailySchedule } from './report-schedule.ts';

export const reportFormats = [
  ...dailySchedule.map(({kind, title}) => ({kind, title})),
  {kind: 'market_close', title: '국내·미국장 마감 일지'},
  {kind: 'scheduled', title: '추가 정기 평가서'},
] as const;
export type ReportFormat = typeof reportFormats[number]['kind'];
export const reportPromptLimit = 4000;
type Prompts = Partial<Record<ReportFormat, string>>;
type ReportPolicy = { enabled: boolean; version: number; resumeAfter: Date | null; prompts: Prompts };

export class ReportPolicyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readReportPolicy(c: Pick<PoolClient, 'query'> = db, lock = false): Promise<ReportPolicy> {
  return (await c.query(`SELECT enabled,version,resume_after AS "resumeAfter",prompts FROM report_policy WHERE singleton${lock ? ' FOR UPDATE' : ''}`)).rows[0];
}

export function allowsReport(policy: ReportPolicy, at: Date) {
  return policy.enabled && (policy.resumeAfter === null || at > policy.resumeAfter);
}

export async function saveReportPolicy(input: Record<string, unknown>) {
  const {enabled, expectedVersion, prompts} = input;
  if (typeof enabled !== 'boolean' || !Number.isInteger(expectedVersion) || !prompts ||
    typeof prompts !== 'object' || Array.isArray(prompts)) {
    throw new ReportPolicyError(400, '발행 상태와 프롬프트를 확인하세요.');
  }
  const raw = prompts as Record<string, unknown>;
  if (Object.keys(raw).some(kind => !reportFormats.some(f => f.kind === kind)) ||
    reportFormats.some(({kind}) => typeof raw[kind] !== 'string' || raw[kind].length > reportPromptLimit || raw[kind].includes('\0'))) {
    throw new ReportPolicyError(400, '보고서별 프롬프트를 4,000자 이내로 입력하세요.');
  }
  return transaction(async c => {
    const before = await readReportPolicy(c, true);
    if (before.version !== expectedVersion) throw new ReportPolicyError(409, '설정이 변경되었습니다. 다시 열어 확인하세요.');
    await c.query(`UPDATE report_policy SET enabled=$1, version=version+1, prompts=$2,
      resume_after=CASE WHEN NOT enabled AND $1 THEN clock_timestamp() ELSE resume_after END WHERE singleton`,
      [enabled, JSON.stringify(raw)]);
    if (before.enabled && !enabled) {
      await c.query(`UPDATE reports r SET analysis_status='paused' FROM daily_report_jobs j
        WHERE j.id=r.id AND r.analysis_status='pending'`);
    }
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)',
      ['reports.policy', enabled ? '정기 보고서 발행 허용' : '정기 보고서 발행 중지']);
    return readReportPolicy(c);
  });
}
