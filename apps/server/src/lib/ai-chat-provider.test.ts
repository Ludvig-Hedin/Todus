import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ settle: vi.fn(), stored: new Map<string, unknown>() }));
vi.mock('../env', () => ({
  env: {
    OPENAI_API_KEY: 'test-only',
    AI_SPEND_GUARD: {
      idFromName: () => 'app',
      get: () => ({
        getResponseState: async (key: string) => mocks.stored.get(key),
        putResponseState: async (key: string, value: unknown) => mocks.stored.set(key, value),
      }),
    },
  },
}));
vi.mock('./ai-spend', () => ({
  reserveAiSpend: async () => ({ settle: mocks.settle }),
  currentAiUserId: (id: string) => id,
}));
import { completionResponse } from './ai-chat-compat';
afterEach(() => {
  vi.unstubAllGlobals();
  mocks.stored.clear();
});
it('uses actual SDK Responses payloads for optional tools and encrypted tool continuation', async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const output =
        requests.length === 1
          ? [
              { id: 'rs-1', type: 'reasoning', encrypted_content: 'opaque', summary: [] },
              {
                id: 'fc-1',
                type: 'function_call',
                call_id: 'call-1',
                name: 'lookup',
                arguments: '{"title":"Todus"}',
              },
            ]
          : [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'Found it', annotations: [] }],
              },
            ];
      return Response.json({
        id: `resp-${requests.length}`,
        created_at: 1,
        model: 'gpt-6-luna',
        output,
        incomplete_details: null,
        usage: { input_tokens: 100, output_tokens: 20 },
      });
    }),
  );
  const tools = [
    {
      type: 'function',
      function: {
        name: 'lookup',
        parameters: {
          type: 'object',
          properties: { title: { type: 'string' }, folder: { type: 'string' } },
          required: ['title'],
        },
      },
    },
  ];
  const messages = [{ role: 'user', content: 'Find Todus' }];
  const first = await completionResponse(
    { model: 'openai/gpt-6-luna', stream: false, messages, tools },
    'owner',
  );
  const data = await first.json();
  expect(first.status).toBe(200);
  expect(data.choices[0].message.tool_calls[0].id).toBe('call-1');
  expect(requests[0].tools).toMatchObject([{ type: 'function', name: 'lookup', strict: false }]);
  const second = await completionResponse(
    {
      model: 'openai/gpt-6-luna',
      stream: false,
      tools,
      messages: [
        ...messages,
        data.choices[0].message,
        { role: 'tool', tool_call_id: 'call-1', content: 'found' },
      ],
    },
    'owner',
  );
  expect(second.status).toBe(200);
  expect((await second.json()).choices[0].message.content).toBe('Found it');
  expect(requests[1].input).toContainEqual(
    expect.objectContaining({ type: 'reasoning', encrypted_content: 'opaque' }),
  );
  expect(requests[1]).toMatchObject({ reasoning: { effort: 'low' }, store: false });
});
