// 앱 데이터 이해 계층: AX·MCP 도구. 합성 조회(views.ts)를 AX 등록부에 올린다. 모두 읽기 전용이다.
import { registerTools, type AxTool } from '../ax-registry.ts';
import { refKinds } from './refs.ts';
import { decisionReplay, entityGet, orderLineage, schemaDescribe, SemanticError, strategy360, symbol360 } from './views.ts';

const refField = (description: string) => ({ type: 'string' as const, maxLength: 100, pattern: '^[a-z]+:[A-Za-z0-9._:-]+$', description });
/** Expected refusals (bad ref, unknown kind) go back to the model as {error}, like other tools. */
const guard = <T>(fn: () => Promise<T> | T) => Promise.resolve().then(fn).catch((e) => {
  if (e instanceof SemanticError) return { error: e.message };
  throw e;
});
export const guessMarket = (symbol: string) => (/^\d{6}$/.test(symbol) ? 'KR' : 'US');

const entityGetTool: AxTool<{ ref: string }> = {
  name: 'entity_get',
  description: 'ref(종류:id) 한 건의 기록과, 그 기록에 이어진 다른 기록의 ref(앞뒤 모두)를 돌려줍니다. 다른 도구 결과에서 본 ref를 따라갈 때 씁니다. 종류: ' + refKinds.join(', ') + '.',
  input: { type: 'object', properties: { ref: refField('예: order:O-017, candidate:D-024, signal:12, strategy:3, stock:KR:005930, event:88') }, required: ['ref'], additionalProperties: false },
  ownerOnly: true,
  run: (i) => guard(() => entityGet(i.ref)),
};
const orderLineageTool: AxTool<{ ref: string }> = {
  name: 'order_lineage',
  description: '주문 하나의 경위를 시각 순서로 돌려줍니다: 시그널 → 전략 → 매매 의도 → 후보(장전 AI 판단·AX 대화) → 제안·실전 승인 → 주문 → 매매 일지 → 알림, 그리고 시그널 결과. "왜 이 주문이 나갔어?", "왜 안 나갔어?"에 먼저 씁니다.',
  input: { type: 'object', properties: { ref: refField('주문·후보·제안·의도·시그널 ref. 예: order:O-017, candidate:INT-5, signal:12') }, required: ['ref'], additionalProperties: false },
  ownerOnly: true,
  run: (i) => guard(() => orderLineage(i.ref)),
};
const symbol360Tool: AxTool<{ symbol: string; market?: 'KR' | 'US' }> = {
  name: 'symbol_360',
  description: '종목 하나에 대해 앱이 가진 것을 한 번에 돌려줍니다: 시세, 보유, 관심 종목, 최근 일봉, 30일 시그널, 진행 중 의도, 주문 안 된 후보, 주문, 공시(자동매매 제외 여부), 알림과 한 줄 요약.',
  input: { type: 'object', properties: {
    symbol: { type: 'string', maxLength: 12, pattern: '^[A-Z0-9][A-Z0-9.-]{0,11}$', description: '종목 코드 (예: 005930, AAPL)' },
    market: { type: 'string', enum: ['KR', 'US'], description: '비우면 6자리 숫자는 KR, 나머지는 US' },
  }, required: ['symbol'], additionalProperties: false },
  ownerOnly: true,
  run: (i) => guard(() => symbol360(i.market ?? guessMarket(i.symbol), i.symbol)),
};
const strategy360Tool: AxTool<{ id: string }> = {
  name: 'strategy_360',
  description: '전략 하나를 한 번에 돌려줍니다: 최신 규칙 버전, 마지막 백테스트 등급, 채택 예산, 성적표, 주간 리뷰, 30일 시그널·의도 수, 주문 상태 수, 시그널 1·5·20일 결과(평균·오른 비율), 알림.',
  input: { type: 'object', properties: { id: { type: 'string', maxLength: 18, pattern: '^\\d{1,18}$', description: '전략 id (strategies_mine에서 확인)' } }, required: ['id'], additionalProperties: false },
  ownerOnly: true,
  run: (i) => guard(() => strategy360(i.id)),
};
const decisionReplayTool: AxTool<{ ref: string }> = {
  name: 'decision_replay',
  description: '과거 판단(후보·시그널·주문) 한 건을 그 시각에 앱이 알던 자료(knownThen)만으로 다시 보여 주고, 나중에 알게 된 결과(learnedLater)를 따로 돌려줍니다. "그때 왜 샀어?", "그 판단이 맞았어?"에 씁니다.',
  input: { type: 'object', properties: { ref: refField('candidate:…, signal:…, order:… 또는 proposal:…') }, required: ['ref'], additionalProperties: false },
  ownerOnly: true,
  run: (i, ctx) => guard(() => decisionReplay(i.ref, ctx.strictReplay === true)),
};
const schemaDescribeTool: AxTool<{ kind?: string }> = {
  name: 'schema_describe',
  description: '앱 데이터 지도: 개체 종류(종목, 시그널, 전략, 의도, 후보, 제안, 주문, 일지, 보고서, 뉴스, 공시, 대화, 알림)마다 표, 시각의 뜻, 단위, 다른 개체와의 연결, 읽는 도구를 돌려줍니다. 어떤 도구를 써야 할지 모를 때 먼저 씁니다.',
  input: { type: 'object', properties: { kind: { type: 'string', enum: refKinds, description: '한 종류만 자세히 (열 설명 포함)' } }, additionalProperties: false },
  run: (i) => guard(() => schemaDescribe(i.kind)),
};

export const semanticTools = [entityGetTool, orderLineageTool, symbol360Tool, strategy360Tool, decisionReplayTool, schemaDescribeTool];
registerTools(...semanticTools);
