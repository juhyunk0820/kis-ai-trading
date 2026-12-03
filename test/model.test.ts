import test from 'node:test';
import assert from 'node:assert/strict';
import { askModel, objectSchema, textField } from '../src/model.ts';
test('Responses request uses server auth, no tools, strict output and no storage', async () => {
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const b = JSON.parse(String(init?.body));
    assert.equal(b.store, false);
    assert.equal(b.tools, undefined);
    assert.equal(b.text.format.strict, true);
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"yes"}' }] }],
    });
  };
  assert.deepEqual(
    await askModel(
      { apiKey: 'test-only', model: 'test' },
      'answer',
      objectSchema({ answer: textField }),
      'read',
      {},
      fetcher,
    ),
    { answer: 'yes' },
  );
});
