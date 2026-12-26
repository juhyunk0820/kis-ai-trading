// 담당 AI 등록부. 앱의 AI 호출은 모두 어느 역할의 일이다(장전 판단, 보고서, 주간 리뷰, 전략 연구, 총괄 AI).
// 역할마다 오너가 모델을 따로 고를 수 있고(비우면 등록된 키의 기본 모델), 호출은 ai_calls에 남아
// AX 패널의 담당 AI 탭과 총괄 AI가 "누가 언제 무엇을 했는지"를 보여 준다.
// 새 AI 작업은 schema name(task)을 taskRoles에 넣으면 된다. 등록되지 않은 task는 'other'로 기록한다.
import { db } from './db.ts';
import { credentials, mode } from './config.ts';
import { reserveCost,settleCost } from './quality-budget.ts';
import { GrantError } from './quality-grants.ts';
import { assignedModel, assignmentFailed, assignmentSnapshot, changeRole, managedTask, taskForRole } from './quality-assignment.ts';
import { setModelRouting } from './model.ts';
import { recordCall, withTrace } from './tracing.ts';
import { registerActions, registerTools, AxActionError, type AxAction, type AxTool } from './ax-registry.ts';
import { reportFormats } from './report-policy.ts';

export const roles = [
  { id: 'supervisor', label: '총괄 AI (AX)', does: 'AX 대화에 답하고, 기능별 도구로 조회하고, 작업 카드 초안을 만듭니다.', when: '오너가 물을 때' },
  { id: 'preopen', label: '장전 판단 AI', does: '자율 주문 후보의 종목·수량·지정가를 정합니다. 자율 주문을 만드는 유일한 AI입니다.', when: '거래일마다 국내·미국 장 시작 전' },
  { id: 'report', label: '보고서 AI', does: '정기·즉시 보고서와 평가서의 해석을 씁니다.', when: '보고서 일정마다, 또는 오너가 발행할 때' },
  { id: 'weekly_review', label: '주간 리뷰 AI', does: '전략 성적을 보고 수정안을 제안합니다. 오너가 승인해야 새 버전이 됩니다.', when: '한 주의 마지막 거래일 뒤' },
  { id: 'strategy_lab', label: '전략 연구 AI', does: '문장을 전략 규칙으로 바꾸고 백테스트 결과를 해설합니다.', when: '오너가 전략을 만들거나 해설을 요청할 때' },
  { id: 'knowledge', label: '지식 저장소', does: '보고서·뉴스·공시·일지·지난 대화를 조각으로 나눠 임베딩하고, 질문과 비슷한 조각을 찾습니다. 모델은 text-embedding-3-small로 고정입니다.', when: '30분마다 새 글 색인, AI가 knowledge_search를 쓸 때' },
] as const;
/** Roles whose model cannot be changed (the knowledge store's vectors depend on one embedding model). */
export const fixedRoles = new Set(['knowledge']);
export type RoleId = (typeof roles)[number]['id'] | 'other';
const taskRoles: Record<string, RoleId> = {
  ax_answer: 'supervisor',
  ax_read: 'supervisor',
  ax_trial: 'supervisor',
  report_trial: 'report',
  strategy_edit_proposal: 'supervisor',
  session_candidates: 'preopen',
  portfolio_report: 'report',
  daily_report_analysis: 'report',
  ax_report_commentary: 'report',
  weekly_review: 'weekly_review',
  strategy_rules: 'strategy_lab',
  backtest_commentary: 'strategy_lab',
  kb_embed: 'knowledge',
  kb_query: 'knowledge',
};
export const roleOf = (task: string): RoleId => taskRoles[task] ?? 'other';
export const modelPattern = /^[A-Za-z0-9._:-]{1,64}$/;

let cache: { at: number; models: Map<string, string> } | null = null;
async function overrides() {
  if (cache && Date.now() - cache.at < 30_000) return cache.models;
  const { rows } = await db.query<{ role: string; model: string }>('SELECT role,model FROM ai_roles WHERE model IS NOT NULL');
  cache = { at: Date.now(), models: new Map(rows.map((r) => [r.role, r.model])) };
  return cache.models;
}

setModelRouting({
  beforeSend:req=>reserveCost({...req,role:roleOf(req.task)}),
  settle:settleCost,
  model: async (task, fallback) => managedTask(task) ? assignedModel(task,fallback) : (await overrides()).get(roleOf(task)) ?? fallback,
  record: async (r) => {
    const id=await recordCall(roleOf(r.task),r);
    if(!r.ok&&managedTask(r.task))await assignmentFailed(r.task,r.model,r.error);
    return id;
  },
  trace: (task, run) => withTrace(task, run),
});

export class RoleError extends Error {
  readonly status:number;
  constructor(message:string,status=400){super(message);this.status=status;}
}
/** Sets (or, with null, clears) a role's model. */
export async function setRoleModel(role: unknown, model: unknown, revision?:unknown,cardId?:string) {
  if (!roles.some((r) => r.id === role)) throw new RoleError('없는 담당 AI입니다.');
  if (fixedRoles.has(role as string)) throw new RoleError('지식 저장소는 임베딩 모델이 고정이라 바꿀 수 없습니다.');
  if (model !== null && (typeof model !== 'string' || !modelPattern.test(model))) throw new RoleError('모델 이름은 영문·숫자·.-_: 64자 이내입니다.');
  try{await changeRole(role as string,model,revision,cardId);}
  catch(e){if(e instanceof GrantError)throw new RoleError(e.message,e.status);throw e;}
  cache = null;
}

/** Each role with its model, what it is doing now, its last call and today's calls (KST day). */
export async function roleStatus() {
  const defaultModel = mode === 'fixture' ? null : (await credentials()).openai?.model ?? null;
  const models = await overrides();
  const assignments=await Promise.all([assignmentSnapshot('ax_read'),assignmentSnapshot('portfolio_report')]);
  const { rows: stats } = await db.query(`SELECT role,count(*)::int AS calls,count(*) FILTER (WHERE NOT ok)::int AS errors,
      coalesce(sum(input_tokens),0)::int AS "inputTokens",coalesce(sum(output_tokens),0)::int AS "outputTokens"
    FROM ai_calls WHERE at >= date_trunc('day', now() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul' GROUP BY role`);
  const { rows: last } = await db.query(`SELECT DISTINCT ON (role) role,at,task,model,ms,ok,error FROM ai_calls ORDER BY role,at DESC`);
  const { rows: [s] } = await db.query('SELECT running,halted,report_times FROM settings');
  const state: Partial<Record<RoleId, string>> = {
    preopen: s.halted ? '비상 정지 중' : s.running ? '자율 주문 허용' : '자율 주문 일시중지',
    report: '정기 보고서 ' + reportFormats.length + '종' + (s.report_times?.length ? ' · 추가 시각 ' + s.report_times.join(', ') : ''),
  };
  const list = [...roles, ...(stats.some((x) => x.role === 'other') || last.some((x) => x.role === 'other')
    ? [{ id: 'other', label: '기타 AI 작업', does: '아직 역할이 정해지지 않은 AI 호출입니다.', when: '-' } as const] : [])];
  return {
    defaultModel,
    /** 합성 계좌: AI를 부르지 않는다. */
    simulated: mode === 'fixture',
    ready: mode === 'fixture' || !!defaultModel,
    roles: list.map((r) => ({
      ...r,
      revision: assignments.find(a=>a.role===r.id)?.revision,
      assignedTask: assignments.find(a=>a.role===r.id&&a.assigned)?.task,
      model: fixedRoles.has(r.id) ? 'text-embedding-3-small' : models.get(r.id) ?? defaultModel,
      fixed: fixedRoles.has(r.id),
      modelOverride: models.get(r.id) ?? null,
      state: state[r.id as RoleId] ?? null,
      last: last.find((x) => x.role === r.id) ?? null,
      today: stats.find((x) => x.role === r.id) ?? { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0 },
    })),
  };
}

const rolesStatusTool: AxTool<Record<string, never>> = {
  name: 'ai_roles_status',
  description: '담당 AI(총괄, 장전 판단, 보고서, 주간 리뷰, 전략 연구)별 사용 모델, 지금 상태, 마지막 호출 시각·성공 여부·오류, 오늘 호출 수와 토큰을 돌려줍니다. "AI가 오늘 뭐 했어?", "장전 판단이 왜 안 돌았어?"에 씁니다.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => await roleStatus(),
};
const roleModelSet: AxAction<{ role: string; model?: string; use_default?: boolean }> = {
  name: 'ai_role_model_set',
  description: '담당 AI 한 역할의 모델을 바꾸거나 기본 모델로 되돌리는 카드입니다.',
  input: {
    type: 'object',
    properties: {
      role: { type: 'string', enum: roles.filter((r) => !fixedRoles.has(r.id)).map((r) => r.id), description: roles.map((r) => r.id + '=' + r.label).join(', ') },
      model: { type: 'string', maxLength: 64, pattern: modelPattern.source, description: '모델 이름. 예: gpt-5.2' },
      use_default: { type: 'boolean', description: 'true면 등록된 키의 기본 모델로 되돌림' },
    },
    required: ['role'],
    additionalProperties: false,
  },
  moneyMoving: false,
  draft: async (i) => {
    const role = roles.find((r) => r.id === i.role)!;
    const task=taskForRole(role.id);
    const assignment=task?await assignmentSnapshot(task):null;
    if (!i.use_default && !i.model) return '바꿀 모델 이름을 알려 주세요.';
    const now = (await overrides()).get(role.id) ?? '기본 모델';
    const next = i.use_default ? '기본 모델' : i.model!;
    if (now === next) return role.label + '은 이미 ' + now + '을 씁니다.';
    return {
      title: role.label + ' 모델 변경',
      pin:assignment?{revision:assignment.revision}:undefined,
      description: role.label + ' · ' + now + ' → ' + next + '\n다음 호출부터 적용합니다. 모델 이름이 틀리면 그 역할의 호출이 실패하고 담당 AI 탭에 오류로 보입니다.' +
        (assignment?.assigned?'\n'+task+' 업무의 '+assignment.model+' 별도 지정을 해제합니다.':'')+
        (role.id === 'preopen' ? '\n장전 판단은 자율 주문 후보를 정합니다. 모델을 바꾼 뒤 첫 판단 결과를 확인하세요.' : ''),
      confirmLabel: '승인 · 모델 변경',
    };
  },
  execute: async (i,ctx) => {
    try { await setRoleModel(i.role, i.use_default ? null : i.model ?? null,i.pin?.revision,ctx.cardId); } catch (e) {
      if (e instanceof RoleError) throw new AxActionError(e.message);
      throw e;
    }
    return '모델을 바꿨습니다. 다음 호출부터 적용합니다.';
  },
};
registerTools(rolesStatusTool);
registerActions(roleModelSet);
