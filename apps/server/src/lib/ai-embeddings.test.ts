import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { OPENAI_API_KEY: 'test-key' },
  reserve: vi.fn(),
  settle: vi.fn(),
}));
vi.mock('../env', () => ({ env: mocks.env }));
vi.mock('./ai-spend', () => ({ reserveAiSpend: mocks.reserve }));
import { createAiEmbedding, AI_EMBEDDING_DIMENSIONS } from './ai-embeddings';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reserve.mockResolvedValue({ settle: mocks.settle });
  mocks.settle.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());
const validResponse = () =>
  new Response(
    JSON.stringify({
      model: 'text-embedding-3-small',
      data: [{ index: 0, embedding: Array.from({ length: AI_EMBEDDING_DIMENSIONS }, () => 0.1) }],
      usage: { prompt_tokens: 2 },
    }),
  );

describe('bounded, metered embeddings', () => {
  it('uses the shared model and dimensions, reserves before fetch and settles input-only usage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(validResponse());
    vi.stubGlobal('fetch', fetchMock);
    const vector = await createAiEmbedding('  hello world  ', 'owner-1');
    expect(vector).toHaveLength(1024);
    expect(mocks.reserve).toHaveBeenCalledWith({
      userId: 'owner-1',
      kind: 'embedding',
      maxCostUsd: (11 * 0.02) / 1_000_000,
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      model: 'text-embedding-3-small',
      input: 'hello world',
      dimensions: 1024,
      encoding_format: 'float',
    });
    expect(mocks.settle).toHaveBeenCalledWith((2 * 0.02) / 1_000_000);
  });

  it('rejects oversized UTF-8 input and missing identity before spending', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(createAiEmbedding('å'.repeat(4097), 'owner-1')).rejects.toThrow(
      'AI_EMBEDDING_INPUT_LIMIT',
    );
    await expect(createAiEmbedding('hello', '')).rejects.toThrow('AI_USER_REQUIRED');
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never calls OpenAI after a budget rejection', async () => {
    mocks.reserve.mockRejectedValue(new Error('AI_DAILY_BUDGET'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(createAiEmbedding('hello', 'owner-1')).rejects.toThrow('AI_DAILY_BUDGET');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry provider errors and settles conservatively', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(createAiEmbedding('hello', 'owner-1')).rejects.toThrow('429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith(undefined);
  });

  it('rejects an incorrect vector dimension instead of mixing indexes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            model: 'text-embedding-3-small',
            data: [{ index: 0, embedding: [0.1] }],
            usage: { prompt_tokens: 2 },
          }),
        ),
      ),
    );
    await expect(createAiEmbedding('hello', 'owner-1')).rejects.toThrow();
    expect(mocks.settle).toHaveBeenCalled();
  });

  it('forwards cancellation to the provider fetch and settles the reservation', async () => {
    const caller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((_url, init) => {
        caller.abort();
        expect(init.signal.aborted).toBe(true);
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      }),
    );
    await expect(createAiEmbedding('hello', 'owner-1', caller.signal)).rejects.toThrow('Aborted');
    expect(mocks.settle).toHaveBeenCalledWith(undefined);
  });
});
