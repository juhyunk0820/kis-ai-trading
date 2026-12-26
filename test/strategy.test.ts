import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyHolds, validatePicks, limitPrice } from '../src/strategy.ts';
import { askModelWithReceipt, objectSchema, setModelRouting, textField } from '../src/model.ts';
import { checkBasket } from '../src/us-power.ts';
test('candidate selection accepts an empty decision and rejects unknown or duplicate references', () => {
  const ref = new Set(['S1']);
  const p = { ref: 'S1', side: 'buy', quantity: 1, limitPct: 0, reason: '근거' };
  assert.deepEqual(validatePicks([], ref), []);
  assert.deepEqual(validatePicks([p], ref), [p]);
  for (const bad of [
    [p, p],
    [{ ...p, ref: 'S0' }],
    [{ ...p, quantity: 0 }],
    [{ ...p, quantity: 1.2 }],
    [{ ...p, limitPct: -100 }],
  ])
    assert.throws(() => validatePicks(bad, ref));
  assert.equal(limitPrice('KR', 75000, 0.1, 'buy'), 75000);
  assert.equal(limitPrice('US', 180.12, 0, 'sell'), 180.12);
});

test('명시적 종목 보류만 집계하고 중복, 제안과 충돌, 미확인 참조를 격리한다', () => {
  const refs = new Set(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
  const hold = { ref:'S2', side:'sell', reason:'  보유분 유지  ' };
  const record = classifyHolds([
    hold, hold, { ...hold, ref:'S1' }, { ...hold, ref:'S0' },
    { ...hold, ref:'S3', side:'none' }, { ...hold, ref:'S4', reason:'  ' },
    { ...hold, ref:'S5' }, { ...hold, ref:'S5', side:'buy' },
  ], refs, new Set(['S1']));
  assert.deepEqual([...record.holds], [['S2', { side:'sell', reason:'보유분 유지' }]]);
  assert.deepEqual([...record.invalid], ['S3','S4','S5']);
  assert.equal(record.rejected, 7);
  assert.equal(record.invalid.has('S6'), false, 'S6 was offered but not selected');
  assert.deepEqual([...classifyHolds(undefined, refs, new Set(['S1'])).invalid], ['S2','S3','S4','S5','S6']);
  assert.equal(classifyHolds([], refs, new Set()).invalid.size, 0);
});

test('구매력 차단은 실제 판단 순서의 첫 탈락 사유를 보존한다', () => {
  const picks = [1,2,3,4,5].map(n => ({
    pick:{ref:'S' + n, side:'buy', quantity:2}, price:10, gate:n === 5 ? 'stopped' : null,
  }));
  const review = checkBasket(picks, new Map([['S1',2], ['S2',null], ['S3',1], ['S4',2]]), 20);
  assert.deepEqual(review.allowed, [picks[0], picks[4]]);
  assert.deepEqual(review.excluded, {unknown:1, quantity:1, budget:1});
  assert.deepEqual([...review.blockedByRef], [['S2','unknown'], ['S3','quantity'], ['S4','budget']]);
});

test('동일 응답에서 실제 호출 모델·ID와 프롬프트 버전을 받으며 기록 실패로 모델을 재호출하지 않는다', async () => {
  const key = { apiKey:'fixture-only', model:'default' };
  let calls = 0;
  const run = () => askModelWithReceipt(key, 'session_candidates', objectSchema({ note:textField }), 'fixture', {}, async (_, init) => {
    calls++;
    assert.equal(JSON.parse(String(init?.body)).model, 'routed');
    return Response.json({ status:'completed', model:'routed-2026', output:[
      { type:'message', content:[{ type:'output_text', text:'{"note":"OK"}' }] },
    ] });
  });
  setModelRouting({ model:async () => 'routed', record:async () => {
    if (calls > 1) throw Error('recorder offline');
    return '123';
  } });
  try {
    const {response, call} = await run();
    assert.equal(calls, 1);
    assert.deepEqual(response, {note:'OK'});
    assert.deepEqual([call.callId, call.model, call.resolvedModel], ['123','routed','routed-2026']);
    assert.equal(call.promptVersion, 'session_candidates@' + call.promptHash);
    assert.ok(Date.parse(call.respondedAt) >= Date.parse(call.requestedAt));
    assert.ok(!JSON.stringify(call).includes(key.apiKey));
    assert.equal((await run()).call.callId, null);
    assert.equal(calls, 2);
  } finally {
    setModelRouting(null);
  }
});
