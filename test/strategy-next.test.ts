import assert from 'node:assert/strict';
import test from 'node:test';
import { isLowGrade, nextStep } from '../src/strategy-next.ts';

test('다음에 할 일: 신뢰도와 상태에 맞는 한 문장', () => {
  assert.equal(nextStep({ status: 'verified', grade: 'A', trades: 40, split: 'pass' }).action, 'signal');
  assert.equal(nextStep({ status: 'verified', grade: 'C', trades: 40, split: 'warn' }).action, 'retest');
  const low = nextStep({ status: 'verified', grade: 'E', trades: 12, split: 'warn' });
  assert.equal(low.action, 'improve'); assert.match(low.text, /신뢰도 E/);
  assert.equal(nextStep({ status: 'verified', grade: 'B', trades: 40, split: 'fail' }).action, 'drop', 'a losing validation window overrides a good grade');
  assert.equal(nextStep({ status: 'draft' }).action, 'test');
  assert.equal(nextStep({ status: 'signal', grade: 'A', scoreStatus: 'stop' }).action, 'drop');
  assert.equal(nextStep({ status: 'signal', grade: 'A', scoreStatus: 'ok' }).action, 'watch');
  assert.equal(nextStep({ status: 'verified', recommend: { status: 'active' } }).action, 'signal');
  assert.match(nextStep({ status: 'paused', recommend: { status: 'demoted', demoteReason: '2주 연속 검증 실패' } }).text, /2주 연속 검증 실패/);
  assert.equal(nextStep({ status: 'archived', grade: 'A' }).action, 'drop');
});

test('D·E·F는 확인이 필요한 낮은 신뢰도', () => {
  assert.deepEqual(['A', 'B', 'C', 'D', 'E', 'F', null].map(isLowGrade), [false, false, false, true, true, true, false]);
});
