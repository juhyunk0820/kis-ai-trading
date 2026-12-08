// "다음에 할 일": one action sentence per strategy, shared by the result card and the library cards.
// The sentence follows the same grade boundaries the buttons follow, so the screen never says "믿기 어렵다" next to a
// primary "시그널로 켜기" button. D·E·F strategies can still be switched on, but only with an explicit confirmation.

export type NextAction = 'signal' | 'watch' | 'retest' | 'improve' | 'drop' | 'test';
export type Next = { action: NextAction; text: string };

/** Grades whose 시그널 needs the owner's explicit confirmation (server rule in updateStrategy). */
export const lowGrades = ['D', 'E', 'F'];
export const isLowGrade = (letter: string | null | undefined) => !!letter && lowGrades.includes(letter);

export type NextInput = {
  status: string;
  grade?: string | null;
  trades?: number | null;
  /** state of the 학습·검증 구간 check of the latest run */
  split?: 'pass' | 'warn' | 'fail' | null;
  scoreStatus?: string | null;
  recommend?: { status: 'active' | 'demoted'; demoteReason?: string | null } | null;
  /** set when the strategy is adopted for auto-trading (stage 4) */
  adopted?: { mode: 'auto' | 'alert'; budgetPct: number | string } | null;
};

export function nextStep(s: NextInput): Next {
  if (s.status === 'archived') return { action: 'drop', text: '보관 중입니다. 다시 쓰려면 꺼낸 뒤 백테스트부터 다시 돌려 보세요.' };
  if (s.recommend?.status === 'demoted')
    return { action: 'drop', text: '추천에서 내려갔습니다' + (s.recommend.demoteReason ? ' (' + s.recommend.demoteReason + ')' : '') + '. 새 신호로 쓰지 마세요.' };
  if (s.status === 'signal') {
    if (s.scoreStatus === 'stop') return { action: 'drop', text: '실전 성적이 기대 범위 아래입니다. 시그널을 끄고 규칙을 고치세요.' };
    if (s.scoreStatus === 'watch') return { action: 'watch', text: '실전 성적이 기대보다 약합니다. 몇 주 더 지켜보고 계속 약하면 끄세요.' };
    if (s.adopted) return { action: 'watch', text: (s.adopted.mode === 'auto' ? '자동매매에 채택됨' : '알림으로 채택됨') + '(예산 ' + Number(s.adopted.budgetPct) +
      '%). 장 마감 뒤 신호가 매매 의도로 넘어갑니다. 성적표를 지켜보세요.' };
    return { action: 'watch', text: '시그널이 켜져 있습니다. 실전 성적표가 쌓이면 자동매매 채택을 결정하세요.' };
  }
  if (s.status === 'paused') return { action: 'retest', text: '멈춘 전략입니다. 최근 구간으로 다시 백테스트해 통하는지 확인한 뒤 켜세요.' };
  if (s.recommend?.status === 'active' && !s.grade)
    return { action: 'signal', text: '추천 엔진의 바스켓 검증을 통과했습니다. 시그널로 켜서 실제 신호를 지켜보세요.' };
  if (!s.grade) return { action: 'test', text: '아직 백테스트 전입니다. 종목을 정해 백테스트부터 돌려 보세요.' };
  if (s.trades === 0) return { action: 'improve', text: '매매가 한 번도 없었습니다. 진입 조건을 완화하거나 기간·종목을 바꿔 다시 테스트하세요.' };
  if (s.split === 'fail') return { action: 'drop', text: '최근(검증) 구간에서 손실이라 지금 시장에서는 쓰지 마세요. 규칙을 고치거나 보관하세요.' };
  if (s.grade === 'A' || s.grade === 'B')
    return { action: 'signal', text: '시그널로 켜서 실제 신호를 몇 주 지켜보세요. 실전 성적이 기대 범위 안이면 자동매매 채택을 검토하세요.' };
  if (s.grade === 'C') return { action: 'retest', text: '다른 종목·기간에서 한 번 더 테스트해 같은 결과가 나오는지 확인한 뒤 켜세요.' };
  return { action: 'improve', text: '신뢰도 ' + s.grade + '라 아직 시그널로 켜지 않는 것이 좋습니다. 경고 항목을 먼저 고쳐 다시 테스트하세요.' };
}
