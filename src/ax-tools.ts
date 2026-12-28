// AX 쪽이 맡은 조회 도구와 작업 카드: 이벤트 기록, 주문, 제안, 운용 제어·위임 한도, 포트폴리오.
// 시그널·전략·데이터 도구와 카드는 그 기능 모듈이 같은 방식으로 등록한다(src/ax-registry.ts).
import { db } from './db.ts';
import { evaluationTool } from './evaluation-ax.ts';
import { currentEvaluation } from './evaluation-service.ts';
import { listEvents, type EventSeverity } from './events.ts';
import { decideProposal, MandateError, readMandate, saveMandate, validateMandate, type Mandate } from './mandate.ts';
import { AxActionError, registerActions, registerTools, type AxAction, type AxTool } from './ax-registry.ts';

const sideName: Record<string, string> = { buy: '매수', sell: '매도' };
const market = { type: 'string', enum: ['KR', 'US'], description: '시장. 생략하면 둘 다' } as const;
const limit = (max: number) => ({ type: 'integer', minimum: 1, maximum: max, description: '최대 건수' }) as const;
const candidateId = { type: 'string', maxLength: 80, pattern: '^[A-Za-z0-9:_-]+$', description: '주문 후보 id' } as const;

const sourceLabel = `CASE WHEN c.origin='owner_chat' THEN 'AX 대화' WHEN c.origin='signal' THEN '시그널 채택'
  WHEN c.source='adopted' THEN coalesce(s.name,'채택 전략') WHEN c.origin='strategy' THEN '장전 AI 판단' ELSE '외부 주문' END`;

const eventsRecent: AxTool<{ kinds?: string[]; limit?: number; min_severity?: EventSeverity }> = {
  name: 'events_recent',
  description: '앱에서 최근 일어난 일(주문 접수·체결·거절, 한도 초과 제안, 비상 정지, 시그널, 전략 정지, 보고서 발행 등)을 최신순으로 돌려줍니다. "오늘 무슨 일 있었어?", "왜 멈췄어?" 같은 질문에 먼저 씁니다.',
  input: {
    type: 'object',
    properties: {
      kinds: { type: 'array', items: { type: 'string' }, maxItems: 10, description: "종류 앞부분으로 거르기. 예: ['order'], ['proposal','control']" },
      limit: limit(50),
      min_severity: { type: 'string', enum: ['info', 'notice', 'warning', 'critical'], description: '이 등급 이상만' },
    },
    additionalProperties: false,
  },
  ownerOnly: true,
  run: async (i) => await listEvents({ kinds: i.kinds, limit: i.limit ?? 20, minSeverity: i.min_severity }),
};

const ordersRecent: AxTool<{ market?: 'KR' | 'US'; limit?: number }> = {
  name: 'orders_recent',
  description: '최근 주문을 최신순으로 돌려줍니다. 각 주문에 자율·지시 구분, 출처(장전 AI 판단, 채택 전략 이름, AX 대화, 시그널 채택), 상태, 체결 수량이 있습니다.',
  input: { type: 'object', properties: { market, limit: limit(50) }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => (await db.query(
    `SELECT o.id,o.created_at AS "createdAt",o.market,o.symbol,coalesce(c.name,o.symbol) AS name,o.side,o.quantity,o.filled,o.price::float8,o.status,
       CASE WHEN c.origin='strategy' AND o.owner_approved_at IS NULL THEN '자율' WHEN c.id IS NULL THEN '외부' ELSE '지시' END AS "orderClass",
       ${sourceLabel} AS source
     FROM orders o LEFT JOIN candidates c ON c.id=o.candidate_id LEFT JOIN strategies s ON s.id=c.strategy_id
     WHERE $1::text IS NULL OR o.market=$1 ORDER BY o.created_at DESC LIMIT $2`, [i.market ?? null, i.limit ?? 20])).rows,
};

const proposalsPending: AxTool<Record<string, never>> = {
  name: 'proposals_pending',
  description: '채택 전략 알림이나 예산·위임 한도로 대기 중인 자율 주문 제안 목록입니다. 오너가 확인하면 지시 주문으로 나가고, 거절하면 보내지 않습니다.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => (await db.query(
    `SELECT p.candidate_id AS "candidateId",p.code,p.reason,p.created_at AS "createdAt",c.market,c.symbol,c.name,c.side,c.quantity,c.price::float8,
       c.trading_date::text AS "tradingDate",${sourceLabel} AS source
     FROM order_proposals p JOIN candidates c ON c.id=p.candidate_id LEFT JOIN strategies s ON s.id=c.strategy_id
     WHERE p.status='pending' ORDER BY p.created_at DESC LIMIT 50`)).rows,
};

const controlsGet: AxTool<Record<string, never>> = {
  name: 'controls_get',
  description: '지금 운용 상태를 돌려줍니다: 자율 주문 허용 여부, 비상 정지, 실전 거래·실전 자율 운용 여부, 운용 위임 한도(시장, 1건·하루 매수 한도, 종목 비중, 하루 손실 한도).',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async (_i, ctx) => {
    const { rows: [s] } = await db.query('SELECT running,halted,live_enabled AS "liveEnabled",autonomous_live AS "autonomousLive" FROM settings');
    return { mode: ctx.mode, autonomousAllowed: s.running, halted: s.halted, liveEnabled: s.liveEnabled, autonomousLive: s.autonomousLive, mandate: await readMandate() };
  },
};

const portfolioLatest: AxTool<Record<string, never>> = {
  name: 'portfolio_latest',
  description: '가장 최근 계좌 평가(평가 시각, 총자산 원화 환산, 현금, 보유 종목)를 돌려줍니다.',
  input: { type: 'object', properties: {}, additionalProperties: false },
  ownerOnly: true,
  run: async () => (await db.query(
    'SELECT as_of AS "asOf",nav::float8 AS "navKrw",cash_krw::float8 AS "cashKrw",fx::float8 AS fx,holdings FROM valuations ORDER BY as_of DESC LIMIT 1')).rows[0] ?? null,
};

async function pendingProposal(id: string) {
  const { rows: [p] } = await db.query(
    `SELECT p.reason,c.market,c.name,c.symbol,c.side,c.quantity,c.price::float8 FROM order_proposals p JOIN candidates c ON c.id=p.candidate_id
     WHERE p.candidate_id=$1 AND p.status='pending'`, [id]);
  return p as { reason: string; market: string; name: string; symbol: string; side: string; quantity: number; price: number } | undefined;
}
const proposalLine = (p: NonNullable<Awaited<ReturnType<typeof pendingProposal>>>) =>
  p.name + ' (' + p.symbol + ') ' + p.quantity + '주 ' + sideName[p.side] + ' · 지정가 ' + p.price.toLocaleString('ko-KR') + (p.market === 'US' ? ' USD' : '원');

const proposalAccept: AxAction<{ candidate_id: string }> = {
  name: 'proposal_accept',
  description: '채택 전략 알림이나 예산·위임 한도로 대기 중인 자율 주문 제안을 확인합니다. 확인하면 지시 주문이 되어 자율 주문 일시중지 중에도 정규장에 검사 후 전송될 수 있습니다.',
  input: { type: 'object', properties: { candidate_id: candidateId }, required: ['candidate_id'], additionalProperties: false },
  moneyMoving: true,
  draft: async (i, ctx) => {
    const p = await pendingProposal(i.candidate_id);
    if (!p) return '확인할 제안이 없습니다. 이미 처리됐거나 주문 후보 id가 다릅니다.';
    return {
      title: p.name + ' 제안 확인',
      description: [proposalLine(p), '멈춘 이유 · ' + p.reason,
        '확인하면 지시 주문이 되어 이번 정규장에 전송합니다.' + (ctx.mode === 'live' ? ' 실전 계좌라 이 카드에 오너 비밀번호를 입력해야 합니다.' : '')].join('\n'),
      confirmLabel: '확인 · 주문 전송',
      expiresSec: 90,
    };
  },
  execute: async (i, ctx) => {
    const problem = await decideProposal(i.candidate_id, true, ctx.now(), 'AX 카드 ' + ctx.cardId,{cardId:ctx.cardId});
    if (problem) throw new AxActionError(problem);
    return '제안을 확인했습니다. 이번 정규장 주문 처리 때 지시 주문으로 전송합니다.';
  },
};

const proposalDismiss: AxAction<{ candidate_id: string }> = {
  name: 'proposal_dismiss',
  description: '채택 전략 알림이나 예산·위임 한도로 대기 중인 자율 주문 제안을 거절합니다.',
  input: { type: 'object', properties: { candidate_id: candidateId }, required: ['candidate_id'], additionalProperties: false },
  moneyMoving: false,
  draft: async (i) => {
    const p = await pendingProposal(i.candidate_id);
    if (!p) return '거절할 제안이 없습니다. 이미 처리됐거나 주문 후보 id가 다릅니다.';
    return { title: p.name + ' 제안 거절', description: proposalLine(p) + '\n이 주문은 보내지 않습니다. 기록은 남습니다.', confirmLabel: '승인 · 보내지 않음' };
  },
  execute: async (i, ctx) => {
    const problem = await decideProposal(i.candidate_id, false, ctx.now(), 'AX 카드 ' + ctx.cardId);
    if (problem) throw new AxActionError(problem);
    return '제안을 거절했습니다. 이 주문은 보내지 않습니다.';
  },
};

const reportsRecent: AxTool<{ limit?: number }> = {
  name: 'reports_recent',
  description: '발행된 평가서·보고서 목록(최신순)과 앞부분 요약을 돌려줍니다. 본문 전체는 report_read로 읽습니다.',
  input: { type: 'object', properties: { limit: limit(20) }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => (await db.query(
    `SELECT id,title,as_of AS "asOf",left(body,400) AS excerpt FROM reports ORDER BY as_of DESC LIMIT $1`, [i.limit ?? 8])).rows,
};
const reportRead: AxTool<{ id: string }> = {
  name: 'report_read',
  description: '평가서·보고서 한 건의 본문을 돌려줍니다(최대 6000자).',
  input: { type: 'object', properties: { id: { type: 'string', maxLength: 120, pattern: '^[A-Za-z0-9:_-]+$', description: '보고서 id' } }, required: ['id'], additionalProperties: false },
  ownerOnly: true,
  run: async (i) => (await db.query(`SELECT id,title,as_of AS "asOf",left(body,6000) AS body FROM reports WHERE id=$1`, [i.id])).rows[0] ?? { error: '보고서가 없습니다.' },
};
const candidatesRecent: AxTool<{ market?: 'KR' | 'US'; limit?: number }> = {
  name: 'candidates_recent',
  description: '최근 주문 후보(장전 AI 판단, 채택 전략, AX 대화)를 최신순으로 돌려줍니다. 후보마다 선정 이유와 근거, 출처, 주문 여부가 있습니다. "오늘 왜 이 종목을 샀어?" 같은 질문에 씁니다.',
  input: { type: 'object', properties: { market, limit: limit(50) }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => (await db.query(
    `SELECT c.id,c.trading_date::text AS "tradingDate",c.market,c.symbol,c.name,c.side,c.quantity,c.price::float8,c.reason,c.evidence,
       ${sourceLabel} AS source,o.status AS "orderStatus",p.status AS "proposalStatus"
     FROM candidates c LEFT JOIN strategies s ON s.id=c.strategy_id LEFT JOIN orders o ON o.candidate_id=c.id
     LEFT JOIN order_proposals p ON p.candidate_id=c.id
     WHERE $1::text IS NULL OR c.market=$1 ORDER BY c.created_at DESC LIMIT $2`, [i.market ?? null, i.limit ?? 20])).rows,
};

type MandateInput = {
  markets?: string[]; kr_order_max?: number; us_order_max?: number; kr_daily_buy_max?: number; us_daily_buy_max?: number;
  max_weight_pct?: number; daily_loss_pct?: number; clear?: string[];
};
const mandateFields = ['kr_order_max', 'us_order_max', 'kr_daily_buy_max', 'us_daily_buy_max', 'max_weight_pct', 'daily_loss_pct'] as const;
const mandateLabels: Record<(typeof mandateFields)[number], string> = {
  kr_order_max: '국내 1건 최대 금액(원)', us_order_max: '미국 1건 최대 금액(USD)', kr_daily_buy_max: '국내 하루 최대 매수(원)',
  us_daily_buy_max: '미국 하루 최대 매수(USD)', max_weight_pct: '종목당 최대 비중(%)', daily_loss_pct: '하루 손실 한도(%)',
};
const mandateValue = (m: Mandate, f: (typeof mandateFields)[number]) => ({
  kr_order_max: m.orderMax.KR, us_order_max: m.orderMax.US, kr_daily_buy_max: m.dailyBuyMax.KR, us_daily_buy_max: m.dailyBuyMax.US,
  max_weight_pct: m.maxWeightPct, daily_loss_pct: m.dailyLossPct,
})[f];
/** The mandate the owner asked for: current values with the given ones changed and the cleared ones emptied. */
function mandatePatch(m: Mandate, i: MandateInput) {
  const v = (f: (typeof mandateFields)[number]) => (i.clear?.includes(f) ? null : i[f] ?? mandateValue(m, f));
  return validateMandate({
    markets: i.markets ?? m.markets,
    orderMax: { KR: v('kr_order_max'), US: v('us_order_max') },
    dailyBuyMax: { KR: v('kr_daily_buy_max'), US: v('us_daily_buy_max') },
    maxWeightPct: v('max_weight_pct'),
    dailyLossPct: v('daily_loss_pct'),
  });
}
const mandateSet: AxAction<MandateInput> = {
  name: 'mandate_set',
  description: '운용 위임 한도(자율 주문이 넘으면 안 되는 범위)를 바꾸는 카드입니다. 오너가 말한 항목만 넣고, 한도를 없애라고 하면 clear에 그 항목을 넣습니다.',
  input: {
    type: 'object',
    properties: {
      markets: { type: 'array', items: { type: 'string', enum: ['KR', 'US'] }, maxItems: 2, description: '자율 주문을 맡길 시장 전체 목록' },
      ...Object.fromEntries(mandateFields.map((f) => [f, { type: 'number', minimum: 0, description: mandateLabels[f] }])),
      clear: { type: 'array', items: { type: 'string', enum: mandateFields }, maxItems: 6, description: '한도를 없앨 항목' },
    },
    additionalProperties: false,
  },
  moneyMoving: true,
  draft: async (i, ctx) => {
    const m = await readMandate();
    let next;
    try { next = mandatePatch(m, i); } catch (e) { if (e instanceof MandateError) return e.message; throw e; }
    const shown = (v: number | null) => (v === null ? '제한 없음' : v.toLocaleString('ko-KR'));
    const lines = [
      ...(next.markets.join() !== m.markets.join() ? ['위임 시장 · ' + (m.markets.join(', ') || '없음') + ' → ' + (next.markets.join(', ') || '없음')] : []),
      ...mandateFields.flatMap((f) => {
        const after = mandateValue({ ...m, ...next, version: m.version, updatedAt: m.updatedAt }, f);
        return after === mandateValue(m, f) ? [] : [mandateLabels[f] + ' · ' + shown(mandateValue(m, f)) + ' → ' + shown(after)];
      }),
    ];
    if (!lines.length) return '바뀌는 위임 한도가 없습니다.';
    return {
      title: '운용 위임 한도 변경',
      description: [...lines, '자율 주문은 다음 주문부터 새 한도를 따릅니다.' + (ctx.mode === 'live' ? ' 실전 계좌라 이 카드에 오너 비밀번호를 입력해야 합니다.' : '')].join('\n'),
      confirmLabel: '승인 · 한도 저장',
      pin: m.version,
    };
  },
  execute: async (i) => {
    try {
      const m = await readMandate();
      await saveMandate(i.pin, mandatePatch(m, i));
    } catch (e) {
      if (e instanceof MandateError) throw new AxActionError(e.message);
      throw e;
    }
    return '운용 위임 한도를 저장했습니다.';
  },
};

registerTools(eventsRecent, ordersRecent, proposalsPending, controlsGet, portfolioLatest, reportsRecent, reportRead, candidatesRecent,
  evaluationTool(currentEvaluation));
registerActions(proposalAccept, proposalDismiss, mandateSet);
