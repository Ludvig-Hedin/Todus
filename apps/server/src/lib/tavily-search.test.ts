import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { TAVILY_API_KEY: 'test-key' },
  spend: vi.fn(),
}));
vi.mock('../env', () => ({ env: mocks.env }));
vi.mock('./ai-spend', () => ({ withAiSpend: mocks.spend }));
import { tavilySearch } from './tavily-search';

beforeEach(() => {
  mocks.env.TAVILY_API_KEY = 'test-key';
  mocks.spend.mockReset().mockImplementation(async (_options, call) => call());
});
afterEach(() => vi.unstubAllGlobals());

describe('bounded web search', () => {
  it('reserves one basic search and preserves sources without an answer upcharge', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { title: 'Official source', url: 'https://example.com/news', content: 'Evidence' },
          ],
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await tavilySearch(' latest news ', 'owner-1');
    expect(mocks.spend).toHaveBeenCalledWith(
      { userId: 'owner-1', kind: 'search', maxCostUsd: 0.008 },
      expect.any(Function),
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      query: 'latest news',
      search_depth: 'basic',
      max_results: 5,
      auto_parameters: false,
      include_answer: false,
    });
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(result.results[0].url).toBe('https://example.com/news');
  });

  it('does not call a provider when credits are exhausted', async () => {
    mocks.spend.mockRejectedValue(new Error('AI limit reached'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(tavilySearch('news', 'owner-1')).rejects.toThrow('AI limit reached');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry a provider failure', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(tavilySearch('news', 'owner-1')).rejects.toThrow('429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
