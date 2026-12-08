import test from 'node:test';
import assert from 'node:assert/strict';
import {checkInput, registerTools, runTool, type InputSchema} from '../src/ax-registry.ts';
import {validEvent} from '../src/events.ts';

const schema: InputSchema = {
  type: 'object',
  properties: {
    market: {type: 'string', enum: ['KR', 'US']},
    limit: {type: 'integer', minimum: 1, maximum: 10},
    kinds: {type: 'array', items: {type: 'string'}, maxItems: 2},
    deep: {type: 'boolean'},
  },
  required: ['market'],
  additionalProperties: false,
};

test('AX 도구 입력은 등록한 형식만 통과한다', () => {
  assert.deepEqual(checkInput(schema, {market: 'KR', limit: 3}), {market: 'KR', limit: 3});
  assert.equal(checkInput(schema, {}), '필요한 입력: market');
  assert.equal(checkInput(schema, {market: 'JP'}), 'market 값은 KR, US 중 하나여야 합니다.');
  assert.equal(checkInput(schema, {market: 'KR', limit: 2.5}), 'limit은 정수여야 합니다.');
  assert.equal(checkInput(schema, {market: 'KR', limit: 11}), 'limit 값이 범위를 벗어났습니다.');
  assert.equal(checkInput(schema, {market: 'KR', kinds: ['a', 'b', 'c']}), 'kinds은 허용된 문자열 목록이어야 합니다.');
  assert.equal(checkInput(schema, {market: 'KR', deep: 'yes'}), 'deep은 true 또는 false여야 합니다.');
  assert.equal(checkInput(schema, {market: 'KR', sql: 'drop'}), '알 수 없는 입력: sql');
  assert.equal(checkInput(schema, []), '입력은 객체여야 합니다.');
});

test('도구 이름은 영역_동작 형식이고 한 번만 등록된다', async () => {
  const tool = {name: 'test_echo', description: '입력을 그대로 돌려줌', input: schema, run: async (i: unknown) => i};
  registerTools(tool);
  assert.throws(() => registerTools(tool), /이미 등록/);
  assert.throws(() => registerTools({...tool, name: 'data.coverage'}), /영역_동작/);
  assert.deepEqual(await runTool('test_echo', {market: 'US'}, {mode: 'fixture', owner: false, now: () => new Date()}), {market: 'US'});
  assert.deepEqual(await runTool('test_echo', {market: 'XX'}, {mode: 'fixture', owner: false, now: () => new Date()}),
    {error: 'market 값은 KR, US 중 하나여야 합니다.'});
  assert.deepEqual(await runTool('nope_tool', {}, {mode: 'fixture', owner: true, now: () => new Date()}), {error: '사용할 수 없는 도구입니다: nope_tool'});
});

test('이벤트 종류는 영역.동작 형식이다', () => {
  assert.equal(validEvent({kind: 'data.backfill.progress', title: '국내 40%'}), null);
  assert.equal(validEvent({kind: 'strategy.demoted', title: 'x', severity: 'warning', market: 'US'}), null);
  assert.ok(validEvent({kind: 'demoted', title: 'x'}));
  assert.ok(validEvent({kind: 'strategy.demoted', title: ''}));
  assert.ok(validEvent({kind: 'strategy.demoted', title: 'x', severity: 'loud' as never}));
});
