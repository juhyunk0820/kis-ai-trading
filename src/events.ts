// 이벤트 기록(app_events). 앱에서 일어난 일을 남기고, AX 알림 피드·보고서 AI·총괄 AI가 읽는다.
// 주문·제안·운용 제어·위임 한도·시그널·전략 정지·보고서·주간 리뷰는 DB 트리거(event-schema.sql)가 기록한다.
// 다른 기능은 recordEvent로 직접 쓴다. 기록 실패는 본 작업을 막지 않는다(트리거 쪽 함수가 경고만 남김).
import type { PoolClient } from 'pg';
import { db } from './db.ts';
import type { Market } from './kis/types.ts';

type Client = Pick<PoolClient, 'query'>;
export type EventSeverity = 'info' | 'notice' | 'warning' | 'critical';

/**
 * 알려진 이벤트 종류. 새 종류는 '영역.동작' 형식이면 스키마 변경 없이 쓸 수 있고, 여기에 한 줄 설명을 더한다.
 * 트리거가 쓰는 것과 각 기능이 recordEvent로 쓰는 것을 함께 적는다.
 */
export const eventKinds = {
  'order.sent': '주문 접수 (자율·지시 구분과 출처 포함)',
  'order.partial': '일부 체결',
  'order.filled': '전량 체결',
  'order.rejected': 'KIS 거절',
  'order.not_sent': '전송 직전 조건 미달로 미전송',
  'order.uncertain': '접수 여부 확인 필요',
  'order.cancelled': '주문 취소',
  'proposal.created': '제안 생성 (위임 한도 초과, 채택 전략 알림, 전략 예산 초과)',
  'proposal.accepted': '오너가 제안을 확인해 지시 주문으로 전송',
  'proposal.dismissed': '오너가 제안을 보내지 않음',
  'control.halted': '비상 정지',
  'control.unhalted': '비상 정지 해제',
  'control.paused': '자율 주문 일시중지',
  'control.resumed': '자율 주문 재개',
  'control.autonomous_live': '실전 자율 운용 켜기·끄기',
  'control.live': '실전 거래 활성화·비활성화',
  'mandate.changed': '운용 위임 한도 저장',
  'signal.created': '규칙 전략의 시그널 생성',
  'signal.holding': '보유 종목에 시장 매도 신호 (시그널·전략 작업)',
  'strategy.started': '전략 시그널 켜짐',
  'strategy.paused': '전략 일시정지 (성적표 자동 정지 포함)',
  'strategy.recommended': '추천 전략으로 승격 (시그널·전략 작업)',
  'strategy.demoted': '추천 전략에서 강등 (시그널·전략 작업)',
  'strategy.adopted': '전략 채택 (실행 방식·예산, 시그널·전략 작업)',
  'strategy.adoption_changed': '채택 조건 변경 (시그널·전략 작업)',
  'strategy.unadopted': '채택 해제 (시그널·전략 작업)',
  'intent.created': '채택 전략의 매매 의도 (시그널·전략 작업)',
  'watch.alert': '관심종목 알림 (가격·등락률·시장 신호, 시그널·전략 작업)',
  'intent.routed': '매매 의도가 자율 주문 후보가 됨 (실행 라우터)',
  'intent.held': '매매 의도 보류: 수량·보유·엇갈림 사유 (실행 라우터)',
  'report.published': '보고서 발행 (정기·즉시)',
  'review.proposed': '주간 리뷰 수정안',
  'data.backfill.progress': '과거 일봉 채우기 진행률 (시그널·전략 작업)',
  'data.backfill.done': '과거 일봉 채우기 완료 (시그널·전략 작업)',
  'storage.backup_done': '외부 저장소(R2) DB 백업 완료',
  'storage.backup_failed': '외부 저장소(R2) DB 백업 실패',
  'storage.low': '앱 데이터 디스크 여유 부족 (15% 미만 주의, 5% 미만 위험)',
  'storage.archived': '오래된 기록 본문을 외부 저장소로 옮김',
  'mcp.connected': '외부 AI 클라이언트가 앱 MCP 서버에 연결 (하루 한 번)',
} as const;

export type AppEvent = {
  id: string;
  at: string;
  kind: string;
  severity: EventSeverity;
  market: Market | null;
  subject: string | null;
  title: string;
  body: string;
  data: Record<string, unknown>;
};
export type EventInput = {
  kind: string;
  title: string;
  severity?: EventSeverity;
  market?: Market | null;
  /** What it is about, as 'type:id' (e.g. 'strategy:12', 'order:O-…'). Lets the panel link to the screen. */
  subject?: string | null;
  body?: string;
  data?: Record<string, unknown>;
  /** Same key twice → recorded once. Use it for anything a worker may repeat (e.g. 'backfill:KR:2026-12-08:40'). */
  dedupe?: string | null;
};

const kindPattern = /^[a-z]+(\.[a-z_]+)+$/;
const severities: EventSeverity[] = ['info', 'notice', 'warning', 'critical'];
export function validEvent(e: EventInput): string | null {
  if (!kindPattern.test(e.kind) || e.kind.length > 60) return 'kind는 영역.동작 형식이어야 합니다.';
  if (!e.title || e.title.length > 200) return 'title은 1~200자여야 합니다.';
  if (e.severity && !severities.includes(e.severity)) return 'severity가 올바르지 않습니다.';
  if (e.market && e.market !== 'KR' && e.market !== 'US') return 'market이 올바르지 않습니다.';
  if (e.subject && e.subject.length > 120) return 'subject는 120자 이하여야 합니다.';
  if (e.dedupe && e.dedupe.length > 200) return 'dedupe는 200자 이하여야 합니다.';
  return null;
}

/** Records one event. Pass the transaction's client to commit it with the change it describes. Throws only on invalid input; a failed write is logged, not thrown. */
export async function recordEvent(e: EventInput, c: Client = db) {
  const problem = validEvent(e);
  if (problem) throw new Error('app_events: ' + problem);
  await c.query('SELECT app_event_put($1,$2,$3,$4,$5,$6,$7,$8)', [
    e.kind, e.severity ?? 'info', e.market ?? null, e.subject ?? null, e.title, e.body ?? '', JSON.stringify(e.data ?? {}), e.dedupe ?? null,
  ]);
}

export type EventQuery = { after?: string | null; before?: string | null; kinds?: string[]; limit?: number; minSeverity?: EventSeverity };
/** Newest first. `after` returns only events newer than that id (for polling), `before` pages back. */
export async function listEvents(q: EventQuery = {}, c: Client = db): Promise<AppEvent[]> {
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
  const id = (v: string | null | undefined) => (v && /^\d{1,18}$/.test(v) ? v : null);
  const prefixes = (q.kinds ?? []).filter((k) => /^[a-z._]{1,60}$/.test(k));
  const floor = severities.indexOf(q.minSeverity ?? 'info');
  const { rows } = await c.query(
    `SELECT id::text,at,kind,severity,market,subject,title,body,data FROM app_events
     WHERE ($1::bigint IS NULL OR id>$1) AND ($2::bigint IS NULL OR id<$2)
       AND (cardinality($3::text[])=0 OR EXISTS(SELECT 1 FROM unnest($3::text[]) p WHERE kind=p OR kind LIKE p||'.%'))
       AND array_position($4::text[],severity)>$5
     ORDER BY app_events.id DESC LIMIT $6`,
    [id(q.after), id(q.before), prefixes, severities, floor, limit],
  );
  return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
}
