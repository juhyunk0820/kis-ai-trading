import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePicks, limitPrice } from '../src/strategy.ts';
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
