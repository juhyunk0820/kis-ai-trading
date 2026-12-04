import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, authorized, revoke } from '../src/auth.ts';
test('sessions are random, authenticated and revocable', () => {
  const a = createSession('owner'),
    b = createSession('demo');
  assert.notEqual(a, b);
  assert(authorized(a));
  assert(authorized(a, 'owner'));
  assert(!authorized(b, 'owner'));
  assert(!authorized('invalid'));
  revoke(a);
  assert(!authorized(a));
  assert(authorized(b));
  revoke(b);
});
