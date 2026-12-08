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

test('도구 호출: 결과를 돌려주고, 마지막 차례에는 도구 없이 답하게 한다', async () => {
  const { askModelWithTools } = await import('../src/model.ts');
  const bodies: any[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    const b = JSON.parse(String(init?.body));
    bodies.push(b);
    // First request: a model without reasoning refuses the include once.
    if (bodies.length === 1) return Response.json({ error: { code: 'invalid_value' } }, { status: 400 });
    if (b.tool_choice === 'auto')
      return Response.json({ status: 'completed', output: [{ type: 'function_call', call_id: 'c' + bodies.length, name: 'events_recent', arguments: '{"limit":3}' }] });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"done"}' }] }] });
  };
  const calls: string[] = [];
  const out = await askModelWithTools({ apiKey: 'k', model: 'm' }, 'answer', objectSchema({ answer: textField }), 'read', { q: 1 },
    [{ name: 'events_recent', description: 'd', parameters: { type: 'object', properties: {}, additionalProperties: false } }],
    async (c) => { calls.push(c.name + c.arguments); return '{"sourceId":"T-' + calls.length + '"}'; }, { maxRounds: 2, fetcher });
  assert.deepEqual(out, { answer: 'done' });
  assert.deepEqual(calls, ['events_recent{"limit":3}', 'events_recent{"limit":3}']);
  assert.deepEqual(bodies[0].include, ['reasoning.encrypted_content']);
  assert.equal(bodies[1].include, undefined);
  assert.equal(bodies[1].store, false);
  assert.equal(bodies[1].tools[0].type, 'function');
  assert.deepEqual(bodies.map((b) => b.tool_choice), ['auto', 'auto', 'auto', 'none']);
  const last = bodies[3].input;
  assert.equal(last[0].role, 'user');
  assert.deepEqual(last.filter((i: any) => i.type === 'function_call_output').map((i: any) => i.output), ['{"sourceId":"T-1"}', '{"sourceId":"T-2"}']);
});
