import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint } from '../src/snapshot-feed.ts';

const snap = (updatedAt: string, price = 100) => ({
  quotes: [{ symbol: '005930', price }],
  state: [{ key: 'worker', value: { ok: true }, updatedAt }],
}) as never;

test('a worker turn that only touched worker_state times does not count as a change', () => {
  assert.equal(fingerprint(snap('2026-12-08T09:00:00Z'), '7'), fingerprint(snap('2026-12-08T09:00:02Z'), '7'));
});
test('a new quote or a new app event is a change', () => {
  assert.notEqual(fingerprint(snap('t'), '7'), fingerprint(snap('t', 101), '7'));
  assert.notEqual(fingerprint(snap('t'), '7'), fingerprint(snap('t'), '8'));
});
