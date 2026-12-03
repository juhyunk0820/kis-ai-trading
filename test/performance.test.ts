import test from 'node:test';
import assert from 'node:assert/strict';
import { portfolioHistory } from '../src/performance.ts';
test('capital deposits do not create performance and unreviewed periods remain unknown', () => {
  const v = [
    { day: 'a', valueKrw: 100 },
    { day: 'b', valueKrw: 220 },
    { day: 'c', valueKrw: 200 },
  ];
  const result = portfolioHistory(v, new Map([['b', 110]]), false);
  assert.equal(result[0], 0);
  assert.ok(Math.abs(result[1]! - 10) < 0.000001);
  assert.equal(result[2], null);
});

test('coverage starts at the first complete account valuation', () => {
  const v = [
    { day: 'a', valueKrw: null },
    { day: 'b', valueKrw: 100 },
    { day: 'c', valueKrw: 110 },
  ];
  const values = portfolioHistory(v, new Map([['c', 0]]), false);
  assert.equal(values[0], null);
  assert.equal(values[1], 0);
  assert.ok(Math.abs(values[2]! - 10) < 0.00001);
});
