import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {liveMandateGaps, orderClass, validateMandate} from '../src/mandate.ts';
import {parseChatCommand} from '../src/chat-command.ts';

test('주문 분류: AI·규칙이 정한 주문만 자율, 오너가 확인하면 지시', () => {
  assert.equal(orderClass('strategy', false), 'autonomous');
  assert.equal(orderClass('strategy', true), 'directed');
  assert.equal(orderClass('signal', false), 'directed');
  assert.equal(orderClass('owner_chat', false), 'directed');
});

// The execution behaviour is covered by mandate-orders.test.ts. Both clients must
// describe the same exception before the owner adopts a signal or pauses automation.
for (const [platform, signals, lab, controls] of [
  ['웹', 'web/signals.js', 'web/lab.js', 'web/app.js'],
  ['Windows', 'desktop/src/SignalsView.tsx', 'desktop/src/StrategyLab.tsx', 'desktop/src/OrderControls.tsx'],
]) {
  test(platform + ' 안내에서 직접 채택한 시그널과 자동 채택 전략의 정지 범위를 구분한다', () => {
    const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    const signal = read(signals);
    assert.match(signal, /직접 채택.*지시 주문.*자율 주문 일시중지 중에도.*전송/);
    assert.match(signal, /비상 정지.*신규 주문/);
    assert.doesNotMatch(signal, /운용 중일 때 장 시작 후 자동 전송/);
    assert.match(read(lab), /직접 채택.*자동.*건별 승인 없이/);
    const control = read(controls);
    assert.match(control, /pause:.*장전 AI.*채택 전략.*직접 채택.*확인한 제안/);
    assert.match(control, /비상 정지.*모든 신규 주문/);
    assert.doesNotMatch(control, /AI가 정한 주문만 멈춥니다/);
  });
}

test('위임 한도 입력 검증과 실전 자율 운용에 필요한 한도', () => {
  const m = validateMandate({markets: ['KR'], orderMax: {KR: '1000000', US: ''}, dailyBuyMax: {KR: 3000000}, maxWeightPct: 20, dailyLossPct: null});
  assert.deepEqual(m.orderMax, {KR: 1000000, US: null});
  assert.equal(m.dailyLossPct, null);
  assert.deepEqual(liveMandateGaps(m), ['하루 손실 한도']);
  assert.deepEqual(liveMandateGaps({...m, markets: ['KR', 'US'], dailyLossPct: 3}), ['미국 1건 최대 금액', '미국 하루 최대 매수 금액']);
  assert.throws(() => validateMandate({markets: ['KR', 'KR'], orderMax: {}, dailyBuyMax: {}}), /시장/);
  assert.throws(() => validateMandate({markets: ['KR'], orderMax: {KR: -1}, dailyBuyMax: {}}), /1건 최대 금액/);
  assert.throws(() => validateMandate({markets: ['KR'], orderMax: {}, dailyBuyMax: {}, maxWeightPct: 120}), /비중/);
});

test('대화 명령: 자율 주문 일시중지와 비상 정지는 다른 작업', () => {
  assert.deepEqual(parseChatCommand('자율 매매 일시중지해줘'), {kind: 'pause'});
  assert.deepEqual(parseChatCommand('자동 주문 재개해'), {kind: 'resume'});
  assert.deepEqual(parseChatCommand('비상 정지'), {kind: 'halt'});
  assert.deepEqual(parseChatCommand('모든 주문을 중지해줘'), {kind: 'halt'});
  assert.deepEqual(parseChatCommand('비상 정지 해제해줘'), {kind: 'unhalt'});
  assert.equal(parseChatCommand('비상 정지하면 어떻게 돼?'), null);
});
