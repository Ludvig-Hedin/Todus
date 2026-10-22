import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  customer: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  returning: vi.fn(),
  end: vi.fn(),
}));
vi.mock('../env', () => ({
  env: {
    AUTUMN_SECRET_KEY: 'mock-only',
    HYPERDRIVE: { connectionString: 'mock-only' },
  },
}));
vi.mock('autumn-js', () => ({
  Autumn: class {
    customers = { get: mocks.customer };
  },
}));
vi.mock('../db/schema', () => ({
  user: {
    id: 'user_id',
    aiUsageUsed: 'ai_usage_used',
    aiUsageResetAt: 'ai_usage_reset_at',
  },
}));
vi.mock('drizzle-orm', () => ({
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    text: strings.join('?'),
    values,
  }),
  eq: (...values: unknown[]) => ({ equal: values }),
  and: (...values: unknown[]) => ({ all: values }),
}));
vi.mock('../db', () => ({
  createDb: () => ({
    db: { update: () => ({ set: mocks.set }) },
    conn: { end: mocks.end },
  }),
}));
import { trackCreditsUsed } from './billing';

const timestamp = Date.parse('2026-01-31T23:59:59Z');
const period = Date.parse('2026-03-01T00:00:00Z');
const intent = { userId: 'owner', credits: 0.2, idempotencyKey: 'stable-id', timestamp };
const deduction = (value = 0.2, reset: number | null = period, balance = 'grant-1') => ({
  balance_id: balance,
  feature_id: 'ai_usage',
  value,
  reset: reset === null ? null : { interval: 'month', resets_at: reset },
});
const tracked = () => ({
  customer_id: 'owner',
  value: 0.2,
  balance: { feature_id: 'ai_usage', unlimited: false },
  deductions: [deduction()],
});
const event = () => ({
  ...tracked(),
  id: 'event-1',
  feature_id: 'ai_usage',
  timestamp,
  properties: { todus_reservation_id: 'stable-id' },
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(timestamp));
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.customer.mockResolvedValue({
    data: {
      features: {
        ai_usage: {
          included_usage: 10,
          balance: 9.8,
          usage: 0.2,
          unlimited: false,
          next_reset_at: period,
        },
      },
    },
  });
  mocks.set.mockReturnValue({ where: mocks.where });
  mocks.where.mockReturnValue({ returning: mocks.returning });
  mocks.returning.mockResolvedValue([{ id: 'owner' }]);
  mocks.end.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('spend debit receipt proof', () => {
  it('pins the synchronous API and stable event identity, with a non-additive matching-period cache write', async () => {
    mocks.fetch.mockResolvedValueOnce(reply(tracked()));
    const receipt = await trackCreditsUsed(intent);
    expect(receipt.periods).toEqual([{ period: new Date(period).toISOString(), value: 0.2 }]);
    const [url, options] = mocks.fetch.mock.calls[0]!;
    expect(url).toBe('https://api.useautumn.com/v1/balances.track');
    expect(options.headers).toMatchObject({
      'x-api-version': '2.6.0',
      'Idempotency-Key': 'stable-id',
    });
    expect(JSON.parse(options.body)).toMatchObject({
      customer_id: 'owner',
      feature_id: 'ai_usage',
      value: 0.2,
      async: false,
      overage_behavior: 'cap',
      timestamp,
      properties: { todus_reservation_id: 'stable-id' },
    });
    expect(mocks.set.mock.calls[0]![0].aiUsageUsed).toMatchObject({
      text: expect.stringContaining('greatest'),
    });
    expect(mocks.where.mock.calls[0]![0].all[1]).toMatchObject({
      text: expect.stringContaining('is not distinct from'),
      values: ['ai_usage_reset_at', new Date(period)],
    });
    expect(mocks.end).toHaveBeenCalledTimes(1);
  });

  it('recovers an exact event receipt after a lost response without sending another debit', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(trackCreditsUsed(intent)).rejects.toThrow('lost response');
    mocks.fetch.mockResolvedValueOnce(reply({ list: [event()], next_cursor: null }));
    await trackCreditsUsed({ ...intent, reconcileOnly: true });
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.useautumn.com/v1/balances.track',
      'https://api.useautumn.com/v1/events.list',
    ]);
  });

  it('does not infer success from duplicate-key, queued, empty, or mismatched results', async () => {
    mocks.fetch.mockResolvedValueOnce(reply({}, 409));
    await expect(trackCreditsUsed(intent)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    mocks.fetch.mockResolvedValueOnce(reply({}, 202));
    await expect(trackCreditsUsed(intent)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    mocks.fetch.mockResolvedValueOnce(reply({ list: [], next_cursor: null }));
    await expect(trackCreditsUsed({ ...intent, reconcileOnly: true })).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    mocks.fetch.mockResolvedValueOnce(
      reply({ list: [{ ...event(), customer_id: 'different' }], next_cursor: null }),
    );
    await expect(trackCreditsUsed({ ...intent, reconcileOnly: true })).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it('requires the full deduction, including for very small charges', async () => {
    mocks.fetch.mockResolvedValueOnce(reply({ ...tracked(), deductions: [deduction(0.1)] }));
    await expect(trackCreditsUsed(intent)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    mocks.fetch.mockResolvedValueOnce(reply({ ...tracked(), value: 1e-12, deductions: [] }));
    await expect(trackCreditsUsed({ ...intent, credits: 1e-12 })).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it('preserves multiple actual grant periods rather than assigning cost by event time', async () => {
    const earlier = Date.parse('2026-02-01T00:00:00Z');
    mocks.fetch.mockResolvedValueOnce(
      reply({
        ...tracked(),
        deductions: [deduction(0.1, earlier, 'first'), deduction(0.1, period, 'second')],
      }),
    );
    expect((await trackCreditsUsed(intent)).periods).toEqual([
      { period: new Date(earlier).toISOString(), value: 0.1 },
      { period: new Date(period).toISOString(), value: 0.1 },
    ]);
  });

  it('accepts empty deductions only with explicit unlimited proof on the synchronous response', async () => {
    mocks.fetch.mockResolvedValueOnce(
      reply({ ...tracked(), deductions: [], balance: { feature_id: 'ai_usage', unlimited: true } }),
    );
    expect((await trackCreditsUsed(intent)).unlimited).toBe(true);
    mocks.fetch.mockResolvedValueOnce(
      reply({ list: [{ ...event(), deductions: [] }], next_cursor: null }),
    );
    await expect(trackCreditsUsed({ ...intent, reconcileOnly: true })).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
  });

  it('replayed receipts repeat authoritative cache snapshots without adding usage locally', async () => {
    mocks.fetch.mockImplementation(async () => reply({ list: [event()], next_cursor: null }));
    await trackCreditsUsed({ ...intent, reconcileOnly: true });
    await trackCreditsUsed({ ...intent, reconcileOnly: true });
    expect(mocks.set).toHaveBeenCalledTimes(2);
    expect(mocks.set.mock.calls[0]![0].aiUsageUsed).toEqual(
      mocks.set.mock.calls[1]![0].aiUsageUsed,
    );
    expect(mocks.set.mock.calls[0]![0].aiUsageUsed.text).not.toContain('+');
  });
  it('requires the authoritative cache period UPDATE to match before confirming', async () => {
    mocks.fetch.mockResolvedValueOnce(reply(tracked()));
    mocks.returning.mockResolvedValueOnce([]);
    await expect(trackCreditsUsed(intent)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    expect(mocks.end).toHaveBeenCalledTimes(1);
  });
});
