import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  settle: vi.fn(),
  restore: vi.fn(async (x) => x),
  save: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('./ai-spend', () => ({ reserveAiSpend: mocks.reserve }));
vi.mock('./ai-response-state', () => ({
  restoreResponseState: mocks.restore,
  saveResponseState: mocks.save,
}));
vi.mock('./ai-model-policy', () => ({ AI_MAX_INPUT_BYTES: 64000, AI_MAX_OUTPUT_TOKENS: 8192 }));
import { guardedAiFetch } from './ai-provider-fetch';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.reserve.mockResolvedValue({ settle: mocks.settle });
  mocks.fetch.mockResolvedValue(Response.json({ usage: { input_tokens: 100, output_tokens: 20 } }));
  vi.stubGlobal('fetch', mocks.fetch);
});
const send = (body: unknown, signal?: AbortSignal) =>
  guardedAiFetch({ userId: 'owner', model: 'openai/gpt-6-luna', effort: 'high', responses: true })(
    'https://provider.test',
    { body: JSON.stringify(body), signal },
  );
describe('prepaid provider boundary', () => {
  it('forces the approved reasoning and token cap, then settles actual usage', async () => {
    await send({
      input: [{ role: 'user', content: 'hello' }],
      max_output_tokens: 99999,
      temperature: 1,
    });
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(body).toMatchObject({
      reasoning: { effort: 'high' },
      max_output_tokens: 8192,
      store: false,
      include: ['reasoning.encrypted_content'],
    });
    expect(body.temperature).toBeUndefined();
    expect(mocks.settle).toHaveBeenCalledWith(0.00002);
  });
  it('makes no paid request when credits reject or cancellation already happened', async () => {
    mocks.reserve.mockRejectedValueOnce(new Error('AI_CREDITS_EXHAUSTED'));
    await expect(send({ input: [] })).rejects.toThrow('AI_CREDITS_EXHAUSTED');
    await expect(send({ input: [] }, AbortSignal.abort())).rejects.toThrow();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it('charges the reserved ceiling when provider usage is missing', async () => {
    mocks.fetch.mockResolvedValue(Response.json({ output: [] }));
    await send({ input: [] });
    expect(mocks.settle).toHaveBeenCalledWith(undefined);
  });
  it('refunds a known pre-generation rejection', async () => {
    mocks.fetch.mockResolvedValue(new Response('invalid', { status: 400 }));
    await send({ input: [] });
    expect(mocks.settle).toHaveBeenCalledWith(0);
  });
});
