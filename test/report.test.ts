import test from 'node:test';
import assert from 'node:assert/strict';
import { reportSlots } from '../src/ax.ts';
import { parseHeadlines } from '../src/headlines.ts';
test('KST report slots catch up after restart and keep one id per local day', () => {
  const slots = reportSlots(['09:00', '22:00'], new Date('2026-12-02T23:05:00Z'));
  assert.equal(slots.length, 0);
  assert.equal(
    reportSlots(['09:00', '22:00'], new Date('2026-12-03T00:05:00Z'))[0].id,
    'R-KST-2026-12-03-0900',
  );
});
test('public headlines keep verifiable source and timestamp', () => {
  const x =
    '<rss><channel><item><title>Rate update</title><link>https://example.org/a</link><pubDate>Thu, 03 Dec 2026 00:00:00 GMT</pubDate></item></channel></rss>';
  assert.equal(parseHeadlines(x, 'example.org').length, 1);
  assert.equal(parseHeadlines(x, 'elsewhere.org').length, 0);
  assert.throws(() => parseHeadlines('<!DOCTYPE rss>', 'example.org'));
});
