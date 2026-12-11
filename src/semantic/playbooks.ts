// 앱 데이터 이해 계층: 플레이북. 자주 묻는 교차 질문을 "어떤 도구를 어떤 순서로 쓰는지"로 적어 둔 것.
// 같은 내용이 MCP 프롬프트(prompts/list, prompts/get)와 AX 패널의 추천 질문(칩)으로 나간다.
import { catalogText } from './entities.ts';

export type PlaybookArg = { name: string; description: string; required: boolean };
export type Playbook = {
  name: string;
  title: string;
  description: string;
  args: PlaybookArg[];
  /** What the owner can type in the AX panel (chip). {arg} is left for the owner when the chip has no default. */
  chip: string;
  steps: string[];
};

export const playbooks: Playbook[] = [
  {
    name: 'order_trace', title: '주문 경위 추적', description: '주문 하나가 어떤 시그널·전략·판단·한도 검사를 거쳐 나갔는지(또는 왜 안 나갔는지) 시간 순서로 설명합니다.',
    args: [{ name: 'ref', description: '주문·후보·제안·의도·시그널 ref (예: order:O-017). 모르면 비워 두세요: 가장 최근 주문을 봅니다.', required: false }],
    chip: '가장 최근 주문은 어떤 경위로 나갔어?',
    steps: ['ref가 없으면 orders_recent(limit 1)로 가장 최근 주문의 ref를 얻는다.', 'order_lineage(ref)로 경위를 읽는다.',
      '각 단계를 시각 순서로 한 줄씩 설명하고, 제안·거절·미전송이 있으면 그 이유(code, note)를 그대로 인용한다.', '결과(outcomes)가 있으면 마지막에 덧붙인다.'],
  },
  {
    name: 'symbol_check', title: '종목 점검', description: '한 종목에 대해 앱이 가진 모든 것(보유, 관심, 시그널, 진행 중 의도, 주문, 공시, 알림)을 한 번에 점검합니다.',
    args: [{ name: 'symbol', description: '종목 코드 (예: 005930, AAPL)', required: true }, { name: 'market', description: 'KR 또는 US (비우면 코드로 추정)', required: false }],
    chip: '삼성전자 지금 상태 한 번에 점검해 줘',
    steps: ['symbol_360(market, symbol)을 부른다.', 'summary 한 줄을 먼저 말하고, 자동매매 제외(block) 공시나 미체결 주문이 있으면 가장 먼저 경고한다.',
      '진행 중 의도·후보가 있으면 order_lineage로 하나씩 이어 볼 수 있다고 안내한다.'],
  },
  {
    name: 'strategy_review', title: '전략 성과 리뷰', description: '전략 하나의 규칙 버전, 백테스트 등급, 예산, 성적표, 최근 시그널과 결과를 함께 검토합니다.',
    args: [{ name: 'strategy', description: '전략 id 또는 이름', required: true }],
    chip: '운용 중인 전략들 성과를 리뷰해 줘',
    steps: ['전략 id를 모르면 strategies_mine으로 찾는다.', 'strategy_360(id)을 부른다.',
      '백테스트 등급과 실제 시그널 결과(outcomes)를 나란히 놓고 차이를 말한다. outcomes는 시그널 기준 수익률이지 체결 손익이 아님을 밝힌다.',
      '성적표 status가 watch/stop이면 이유와 다음 행동(일시정지 카드 등)을 제안만 한다.'],
  },
  {
    name: 'decision_replay', title: '과거 판단 재현', description: '그때 앱이 알던 자료만으로 판단을 다시 보고, 나중에 알게 된 결과와 나눠 설명합니다(사후 확신 막기).',
    args: [{ name: 'ref', description: '후보·시그널·주문 ref', required: true }],
    chip: '어제 장전 AI 판단을 그때 자료로 다시 봐 줘',
    steps: ['ref가 없으면 candidates_recent로 고른다.', 'decision_replay(ref)를 부른다.',
      'knownThen만으로 판단이 타당했는지 먼저 평가하고, learnedLater는 따로 "나중에 안 것"으로 말한다. 둘을 섞지 않는다.'],
  },
  {
    name: 'daily_ops', title: '하루 운영 점검', description: '오늘 주문·제안·알림·운용 상태를 모아 하루를 점검합니다.',
    args: [{ name: 'market', description: 'KR 또는 US (비우면 둘 다)', required: false }],
    chip: '오늘 운영 점검해 줘',
    steps: ['controls_get으로 운용 상태(정지·한도)를 먼저 본다.', 'events_recent(min_severity notice)와 proposals_pending, orders_recent를 부른다.',
      '경고 이상 알림과 대기 중인 제안을 먼저, 그다음 체결·미체결 주문을 말한다. 각 줄의 ref를 함께 적는다.'],
  },
  {
    name: 'anomaly_explain', title: '이상 징후 설명', description: '경고 알림(거절, 접수 불확실, 전략 정지, 데이터 지연 등) 하나의 원인을 관련 기록을 따라가며 설명합니다.',
    args: [{ name: 'ref', description: '알림 ref (event:번호). 비우면 최근 경고를 고릅니다.', required: false }],
    chip: '최근 경고 알림은 왜 생긴 거야?',
    steps: ['ref가 없으면 events_recent(min_severity warning, limit 5)에서 고른다.', 'entity_get(event ref)로 알림과 대상(subject)을 읽는다.',
      '대상이 주문·후보면 order_lineage, 전략이면 strategy_360, 종목이면 symbol_360으로 이어 읽고 원인을 말한다. 추측은 추측이라고 밝힌다.'],
  },
];

export const playbook = (name: string) => playbooks.find((p) => p.name === name);

/** The prompt text one playbook gives a model: the goal, the arguments filled in, and the steps. */
export function playbookPrompt(p: Playbook, args: Record<string, string> = {}) {
  const given = p.args.map((a) => `- ${a.name}: ${args[a.name]?.trim() || '(비어 있음)'}`).join('\n');
  return `${p.title}: ${p.description}\n\n입력\n${given}\n\n순서\n${p.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n` +
    '모든 숫자는 도구 결과에 있는 것만 인용하고, 근거가 된 줄의 ref를 함께 적으세요.';
}

/** Server instructions for MCP clients, built from the catalog so they never drift from the code. */
export function serverInstructions() {
  return '한국투자증권(KIS) 계좌로 운용하는 개인 AI 자동매매 앱의 조회 도구입니다. 모든 도구는 읽기 전용이며 주문·설정 변경은 앱에서 오너가 직접 확인해야 합니다.\n' +
    '여러 표에 걸친 질문은 합성 도구를 먼저 쓰세요: order_lineage(주문 경위), symbol_360(종목 한눈에), strategy_360(전략 한눈에), decision_replay(그때 알던 자료로 판단 재현), entity_get(ref 한 건과 연결).\n' +
    '결과의 ref(종류:id)를 다음 도구에 그대로 넘기면 이어서 조회됩니다. 표 구조는 schema_describe 또는 자료 kis://schema/entities에 있습니다.\n' +
    '숫자는 도구 결과에 있는 것만 인용하고, 결과의 기록 시각을 함께 말하세요.\n\n앱의 개체\n' + catalogText();
}
