import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { JEV_LABEL_PILOT_ENABLED: 'false', TYPESAFE_API_KEY: 'test-key' },
  spend: vi.fn(),
}));
vi.mock('../env', () => ({ env: mocks.env }));
vi.mock('./ai-spend', () => ({ withAiSpend: mocks.spend }));
import { evaluateJevLabels } from './jev-classifier';

const rules = [{ name: 'Invoices', usecase: 'Payment requests and invoices.' }];
beforeEach(() => {
  mocks.env.JEV_LABEL_PILOT_ENABLED = 'false';
  mocks.env.TYPESAFE_API_KEY = 'test-key';
  mocks.spend.mockReset().mockImplementation(async (_options, call) => call());
});
afterEach(() => vi.unstubAllGlobals());

describe('JEV shadow pilot', () => {
  it('stays off until explicitly enabled and skips oversized evidence', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await evaluateJevLabels(rules, 'invoice', 'owner-1')).toBeNull();
    mocks.env.JEV_LABEL_PILOT_ENABLED = 'true';
    expect(await evaluateJevLabels(rules, 'x'.repeat(12001), 'owner-1')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.spend).not.toHaveBeenCalled();
  });

  it('uses the pinned classifier and returns probabilities rather than live labels', async () => {
    mocks.env.JEV_LABEL_PILOT_ENABLED = 'true';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'jev-1.14.0',
          answers: { label_0: { type: 'noul', noul: 0.98 } },
          usage: { input_tokens: 120, output_tokens: 12 },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await evaluateJevLabels(rules, 'Please pay invoice 123.', 'owner-1');
    expect(result).toEqual({
      model: 'jev-1.14.0',
      probabilities: [{ name: 'Invoices', probability: 0.98 }],
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('jev-1.14.0');
    expect(mocks.spend.mock.calls[0][0]).toMatchObject({
      userId: 'owner-1',
      kind: 'classification',
    });
    expect(mocks.spend.mock.calls[0][0].maxCostUsd).toBeGreaterThan(0);
  });

  it('rejects malformed or partial answers instead of accepting a label', async () => {
    mocks.env.JEV_LABEL_PILOT_ENABLED = 'true';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            model: 'jev-1.14.0',
            answers: {},
            usage: { input_tokens: 10, output_tokens: 0 },
          }),
        ),
      ),
    );
    await expect(evaluateJevLabels(rules, 'invoice', 'owner-1')).rejects.toThrow('Incomplete');
  });
});
