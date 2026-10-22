import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generate: vi.fn(), stream: vi.fn(), model: vi.fn() }));
vi.mock('ai', () => ({
  generateText: mocks.generate,
  streamText: mocks.stream,
  jsonSchema: (schema: unknown) => ({ jsonSchema: schema }),
}));
vi.mock('./ai-model-policy', () => ({ AI_MAX_OUTPUT_TOKENS: 8192, createCloudModel: mocks.model }));
import { completionResponse } from './ai-chat-compat';

const tool = {
  type: 'function',
  function: {
    name: 'lookup',
    parameters: { type: 'object', properties: { id: { type: 'string' } } },
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.model.mockReturnValue({ modelId: 'responses-model' });
  mocks.generate.mockResolvedValue({
    text: 'Done',
    reasoning: undefined,
    toolCalls: [],
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5 },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('chat completions compatibility', () => {
  it('preserves images, prior tool calls and their matching results through the SDK', async () => {
    const response = await completionResponse(
      {
        model: 'openai/gpt-6-luna',
        stream: false,
        max_tokens: 20000,
        tools: [tool],
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Read this' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,YQ==', detail: 'low' },
              },
            ],
          },
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'lookup', arguments: '{"id":"123"}' },
              },
            ],
          },
          { role: 'tool', tool_call_id: 'call-1', content: '{"found":true}' },
        ],
      },
      'owner-1',
      undefined,
      'research',
    );
    expect(response.status).toBe(200);
    expect(mocks.model).toHaveBeenCalledWith('openai/gpt-6-luna', 'research', 'owner-1');
    const options = mocks.generate.mock.calls[0][0];
    expect(options).toMatchObject({ maxRetries: 0, maxSteps: 1, maxTokens: 8192 });
    expect(options.tools.lookup.execute).toBeUndefined();
    expect(options.messages[0].content[1].image.toString()).toBe('data:image/png;base64,YQ==');
    expect(options.messages[1].content[0]).toEqual({
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'lookup',
      args: { id: '123' },
    });
    expect(options.messages[2].content[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'lookup',
      result: { found: true },
    });
    expect((await response.json()).usage).toEqual({
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
    });
  });

  it('returns JSON tool calls with IDs, arguments and the tool_calls finish reason', async () => {
    mocks.generate.mockResolvedValue({
      text: '',
      reasoning: undefined,
      toolCalls: [{ toolCallId: 'call-2', toolName: 'lookup', args: { id: '456' } }],
      finishReason: 'tool-calls',
      usage: { promptTokens: 15, completionTokens: 6 },
    });
    const response = await completionResponse(
      { messages: [{ role: 'user', content: 'Find it' }], tools: [tool] },
      'owner-1',
    );
    const json = await response.json();
    expect(json.choices[0]).toMatchObject({
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [{ id: 'call-2', function: { name: 'lookup', arguments: '{"id":"456"}' } }],
      },
    });
  });

  it('streams text, reasoning, tool calls and final usage in the native parser format', async () => {
    mocks.stream.mockReturnValue({
      fullStream: (async function* () {
        yield { type: 'reasoning', textDelta: 'Checking' };
        yield { type: 'text-delta', textDelta: 'Found' };
        yield { type: 'tool-call', toolCallId: 'call-3', toolName: 'lookup', args: { id: '789' } };
        yield {
          type: 'finish',
          finishReason: 'tool-calls',
          usage: { promptTokens: 20, completionTokens: 8 },
        };
      })(),
    });
    const response = await completionResponse(
      { stream: true, messages: [{ role: 'user', content: 'Find it' }], tools: [tool] },
      'owner-1',
    );
    const text = await response.text();
    const chunks = text
      .split('\n\n')
      .filter((event) => event.startsWith('data: {'))
      .map((event) => JSON.parse(event.slice(6)));
    expect(chunks[0].choices[0].delta.reasoning).toBe('Checking');
    expect(chunks[1].choices[0].delta.content).toBe('Found');
    expect(chunks[2].choices[0].delta.tool_calls[0]).toMatchObject({
      index: 0,
      id: 'call-3',
      function: { name: 'lookup', arguments: '{"id":"789"}' },
    });
    expect(chunks[3]).toMatchObject({
      choices: [{ finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 20, completion_tokens: 8 },
    });
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true);
  });

  it('rejects unsupported media and malformed tool arguments before any paid model call', async () => {
    const response = await completionResponse(
      {
        messages: [
          { role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'audio' } }] },
        ],
      },
      'owner-1',
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toBe('AI_MEDIA_UNSUPPORTED');
    const invalid = await completionResponse(
      {
        messages: [
          {
            role: 'assistant',
            tool_calls: [{ id: 'c', function: { name: 'lookup', arguments: '{' } }],
          },
        ],
      },
      'owner-1',
    );
    expect(invalid.status).toBe(400);
    expect(mocks.model).not.toHaveBeenCalled();
  });

  it('propagates caller cancellation into the SDK request', async () => {
    const caller = new AbortController();
    await completionResponse(
      { messages: [{ role: 'user', content: 'Hi' }] },
      'owner-1',
      caller.signal,
    );
    expect(mocks.generate.mock.calls[0][0].abortSignal).toBeInstanceOf(AbortSignal);
    const aborted = new AbortController();
    aborted.abort();
    const response = await completionResponse(
      { messages: [{ role: 'user', content: 'Hi' }] },
      'owner-1',
      aborted.signal,
    );
    expect(response.status).toBe(499);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
  });

  it('emits a type:error event for a streaming provider failure', async () => {
    mocks.stream.mockReturnValue({
      fullStream: (async function* () {
        yield { type: 'error', error: new Error('AI_DAILY_BUDGET') };
      })(),
    });
    const response = await completionResponse(
      { stream: true, messages: [{ role: 'user', content: 'Hi' }] },
      'owner-1',
    );
    const text = await response.text();
    expect(text).toContain('"type":"error"');
    expect(text).toContain('AI_DAILY_BUDGET');
  });
});
