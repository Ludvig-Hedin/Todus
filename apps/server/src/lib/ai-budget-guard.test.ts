import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreditDebitIntent } from './billing';

const { debit, syncCache } = vi.hoisted(() => ({ debit: vi.fn(), syncCache: vi.fn() }));
vi.mock('./billing', () => ({ trackCreditsUsed: debit, syncCreditDebitCache: syncCache }));

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: unknown) {}
  },
}));
import { AISpendGuard } from './ai-budget-guard';

function fixture() {
  const records = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => structuredClone(records.get(key)),
    put: async (key: string, value: unknown) => {
      records.set(key, structuredClone(value));
    },
    delete: async (key: string) => records.delete(key),
    list: async ({ prefix, limit }: { prefix: string; limit: number }) =>
      new Map(
        [...records]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit),
      ),
    getAlarm: async () => alarm,
    setAlarm: async (value: number) => {
      alarm = value;
    },
    transaction: async (run: (tx: unknown) => unknown) => run(storage),
  };
  const guard = new AISpendGuard({ storage } as unknown as DurableObjectState, {} as never);
  return { guard, records };
}
const request = (id: string, userId = 'owner', maximum = 1) => ({
  id,
  userId,
  maximum,
  period: 'no-reset',
  userUsed: 0,
  userLimit: 10,
  daily: 20,
  monthly: 50,
});
beforeEach(() => {
  debit.mockReset();
  syncCache.mockReset();
  syncCache.mockResolvedValue({ period: 'no-reset', used: 0 });
  debit.mockImplementation(async (intent: CreditDebitIntent) => ({
    id: intent.idempotencyKey,
    userId: intent.userId,
    value: intent.credits,
    timestamp: intent.timestamp,
    periods: [{ period: 'no-reset', value: intent.credits }],
    unlimited: false,
  }));
});
afterEach(() => vi.useRealTimers());

describe('durable AI reservations', () => {
  it('holds simultaneous cost, settles once and releases user concurrency', async () => {
    const { guard, records } = fixture();
    await guard.reserve(request('one'));
    await guard.reserve(request('two'));
    await expect(guard.reserve(request('three'))).rejects.toThrow('AI_CONCURRENCY_LIMIT');
    await guard.settle('one', 0.2);
    await guard.settle('one', 1);
    await guard.reserve(request('three'));
    expect(records.get('user:owner:no-reset')).toEqual({ used: 0.2, reserved: 2, active: 2 });
  });
  it('recovers abandoned reservations at their full reserved cost', async () => {
    vi.useFakeTimers();
    const { guard, records } = fixture();
    await guard.reserve(request('lost'));
    vi.advanceTimersByTime(6 * 60_000 + 1);
    await guard.alarm();
    expect(records.get('user:owner:no-reset')).toEqual({ used: 1, reserved: 0, active: 0 });
    expect(records.get('active')).toBe(0);
  });
  it('blocks all further spend if real usage exceeds the conservative reservation', async () => {
    const { guard } = fixture();
    await guard.reserve(request('over'));
    await guard.settle('over', 2);
    await expect(guard.reserve(request('next'))).rejects.toThrow(
      'AI_BUDGET_RECONCILIATION_REQUIRED',
    );
  });
  it('retains encrypted provider state immediately and expires it', async () => {
    vi.useFakeTimers();
    const { guard } = fixture();
    const state = [
      { type: 'reasoning', encrypted_content: 'opaque' },
      { type: 'function_call', call_id: 'one' },
    ];
    await guard.putResponseState('ai-response:owner:model:one', state);
    expect(await guard.getResponseState('ai-response:owner:model:one')).toEqual(state);
    vi.advanceTimersByTime(30 * 60_000 + 1);
    expect(await guard.getResponseState('ai-response:owner:model:one')).toBeNull();
  });
  it('carries pending cost across UTC day/month boundaries and settles both periods', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T23:59:50Z'));
    const { guard, records } = fixture();
    await guard.reserve({ ...request('night', 'owner', 5), daily: 10, monthly: 10 });
    vi.setSystemTime(new Date('2026-02-01T00:00:05Z'));
    await expect(
      guard.reserve({ ...request('morning', 'other', 6), daily: 10, monthly: 10 }),
    ).rejects.toThrow('AI_APP_BUDGET_EXHAUSTED');
    await guard.settle('night', 4);
    expect(records.get('day:2026-02-01')).toMatchObject({ used: 4 });
    expect(records.get('month:2026-02')).toMatchObject({ used: 4 });
    await guard.reserve({ ...request('morning', 'other', 6), daily: 10, monthly: 10 });
  });
  it('keeps per-user concurrency across credit reset periods', async () => {
    const { guard } = fixture();
    await guard.reserve(request('one'));
    await guard.reserve(request('two'));
    await expect(
      guard.reserve({ ...request('new'), period: new Date(Date.now() + 86_400_000).toISOString() }),
    ).rejects.toThrow('AI_CONCURRENCY_LIMIT');
  });
  it('reserves old-period personal liability before admitting a reset balance', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T23:59:50Z'));
    const { guard } = fixture();
    const oldPeriod = '2026-02-01T00:00:00.000Z';
    const nextPeriod = '2026-03-01T00:00:00.000Z';
    await guard.reserve({ ...request('old', 'owner', 0.5), period: oldPeriod, userLimit: 0.5 });
    vi.setSystemTime(new Date('2026-02-01T00:00:05Z'));
    await expect(
      guard.reserve({ ...request('next', 'owner', 0.5), period: nextPeriod, userLimit: 0.5 }),
    ).rejects.toThrow('AI_CREDITS_EXHAUSTED');
    debit.mockImplementationOnce(async (intent: CreditDebitIntent) => ({
      id: intent.idempotencyKey,
      userId: intent.userId,
      value: intent.credits,
      timestamp: intent.timestamp,
      periods: [{ period: nextPeriod, value: intent.credits }],
      unlimited: false,
    }));
    syncCache.mockResolvedValueOnce({ period: nextPeriod, used: 0.2 });
    await guard.settle('old', 0.2);
    await expect(
      guard.reserve({ ...request('next', 'owner', 0.4), period: nextPeriod, userLimit: 0.5 }),
    ).rejects.toThrow('AI_CREDITS_EXHAUSTED');
  });
  it('rejects expired periods and delayed snapshots that would rewind the user period', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-20T00:00:00Z'));
    const { guard, records } = fixture();
    const earlier = '2026-02-01T00:00:00.000Z';
    const later = '2026-03-01T00:00:00.000Z';
    await guard.reserve({ ...request('new'), period: later });
    await expect(guard.reserve({ ...request('delayed'), period: earlier })).rejects.toThrow(
      'AI_CREDITS_PERIOD_STALE',
    );
    expect(records.get('user-period:owner')).toBe(`user:owner:${later}`);
    vi.setSystemTime(new Date(later));
    await expect(guard.reserve({ ...request('expired'), period: later })).rejects.toThrow(
      'AI_CREDITS_PERIOD_STALE',
    );
  });

  it('retains liability during debit across reset, then uses the receipt period only', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T23:59:50Z'));
    const { guard, records } = fixture();
    const oldPeriod = '2026-02-01T00:00:00.000Z';
    const nextPeriod = '2026-03-01T00:00:00.000Z';
    const finalPeriod = '2026-04-01T00:00:00.000Z';
    await guard.reserve({ ...request('old', 'owner', 0.5), period: oldPeriod });
    let confirm!: () => void;
    const confirmation = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    debit.mockImplementationOnce(async (intent: CreditDebitIntent) => {
      await confirmation;
      return {
        id: intent.idempotencyKey,
        userId: intent.userId,
        value: intent.credits,
        timestamp: intent.timestamp,
        periods: [{ period: nextPeriod, value: intent.credits }],
        unlimited: false,
      };
    });
    const settlement = guard.settle('old', 0.2);
    await vi.waitFor(() => expect(debit).toHaveBeenCalledTimes(1));
    vi.setSystemTime(new Date('2026-02-01T00:00:05Z'));
    await expect(guard.reserve({ ...request('during'), period: nextPeriod })).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    syncCache.mockResolvedValueOnce({ period: nextPeriod, used: 0.2 });
    confirm();
    await settlement;
    expect(records.get(`user:owner:${nextPeriod}`)).toMatchObject({ used: 0.2 });
    vi.setSystemTime(new Date('2026-03-01T00:00:05Z'));
    await guard.reserve({ ...request('later', 'owner', 0.5), period: finalPeriod, userLimit: 0.5 });
    expect(records.has('user-debt:owner')).toBe(false);
    expect(records.get(`user:owner:${finalPeriod}`)).toMatchObject({ used: 0, reserved: 0.5 });
  });

  it('recovers the immutable receipt after Worker loss without settling or dispatching twice', async () => {
    const first = fixture();
    await first.guard.reserve(request('lost'));
    debit.mockRejectedValueOnce(new Error('lost response'));
    await expect(first.guard.settle('lost', 0.2)).rejects.toThrow('lost response');
    const intent = structuredClone(first.records.get('debit:lost')) as CreditDebitIntent;
    expect(first.records.get('user-pending:owner')).toBe(1);
    const recovered = fixture();
    for (const [key, value] of first.records) recovered.records.set(key, structuredClone(value));
    await recovered.guard.settle('lost', 0.9);
    expect(debit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        idempotencyKey: intent.idempotencyKey,
        timestamp: intent.timestamp,
        credits: 0.2,
        reconcileOnly: true,
      }),
    );
    expect(recovered.records.get('user:owner:no-reset')).toMatchObject({ used: 0.2 });
    expect(recovered.records.get('user-pending:owner')).toBe(0);
    await recovered.guard.settle('lost', 0.9);
    expect(debit).toHaveBeenCalledTimes(2);
    await expect(recovered.guard.reserve(request('lost'))).rejects.toThrow('AI_DUPLICATE_REQUEST');
  });

  it('keeps unknown legacy debt unassigned and blocks only its owner', async () => {
    const { guard, records } = fixture();
    records.set('user-debt:owner', 0.4);
    await expect(guard.reserve(request('unknown'))).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    expect(records.get('user-debt:owner')).toBe(0.4);
    expect(records.has('user:owner:no-reset')).toBe(false);
    await guard.reserve(request('other', 'other'));
  });

  it('replaces provisional personal usage with receipt periods, including rollover grants', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-20T00:00:00Z'));
    const { guard, records } = fixture();
    const original = '2026-02-01T00:00:00.000Z';
    const actual = '2026-03-01T00:00:00.000Z';
    await guard.reserve({ ...request('rollover'), period: original });
    debit.mockImplementationOnce(async (intent: CreditDebitIntent) => ({
      id: intent.idempotencyKey,
      userId: intent.userId,
      value: intent.credits,
      timestamp: intent.timestamp,
      periods: [
        { period: 'no-reset', value: 0.1 },
        { period: actual, value: 0.1 },
      ],
      unlimited: false,
    }));
    syncCache.mockResolvedValueOnce({ period: actual, used: 0.2 });
    await guard.settle('rollover', 0.2);
    expect(records.get(`user:owner:${original}`)).toMatchObject({ used: 0 });
    expect(records.get('user:owner:no-reset')).toMatchObject({ used: 0.1 });
    expect(records.get(`user:owner:${actual}`)).toMatchObject({ used: 0.1 });
    expect(records.get(`user-floor:owner:${actual}`)).toBe(0.2);
    expect(records.get('day:2026-01-20')).toMatchObject({ used: 0.2 });
  });

  it('persists the receipt before failed cache confirmation and retries only that cache', async () => {
    const first = fixture();
    await first.guard.reserve(request('cache-loss'));
    syncCache.mockRejectedValueOnce(new Error('cache unavailable'));
    await expect(first.guard.settle('cache-loss', 0.2)).rejects.toThrow('cache unavailable');
    expect(first.records.get('debit:cache-loss')).toHaveProperty('receipt');
    await expect(first.guard.reserve(request('blocked'))).rejects.toThrow(
      'AI_BILLING_RECONCILIATION_REQUIRED',
    );
    const recovered = fixture();
    for (const [key, value] of first.records) recovered.records.set(key, structuredClone(value));
    await recovered.guard.settle('cache-loss', 0.9);
    expect(debit).toHaveBeenCalledTimes(1);
    expect(recovered.records.get('user-pending:owner')).toBe(0);
  });

  it('retains the confirmed aggregate floor despite a later stale subscription cache', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-20T00:00:00Z'));
    const { guard, records } = fixture();
    const current = '2026-02-01T00:00:00.000Z';
    await guard.reserve({ ...request('cross-grant', 'owner', 0.2), period: current });
    syncCache.mockResolvedValueOnce({ period: current, used: 0.2 });
    await guard.settle('cross-grant', 0.2);
    expect(records.get(`user:owner:${current}`)).toMatchObject({ used: 0 });
    expect(records.get(`user-floor:owner:${current}`)).toBe(0.2);
    await expect(
      guard.reserve({
        ...request('stale', 'owner', 0.4),
        period: current,
        userUsed: 0,
        userLimit: 0.5,
      }),
    ).rejects.toThrow('AI_CREDITS_EXHAUSTED');
  });

  it('keeps aggregate floors monotonic when two confirmations finish in reverse order', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-20T00:00:00Z'));
    const { guard, records } = fixture();
    const period = '2026-02-01T00:00:00.000Z';
    await guard.reserve({ ...request('a', 'owner', 0.2), period });
    await guard.reserve({ ...request('b', 'owner', 0.2), period });
    let releaseFirst!: () => void;
    const firstSnapshot = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    syncCache.mockImplementationOnce(async () => {
      await firstSnapshot;
      return { period, used: 0.2 };
    });
    syncCache.mockResolvedValueOnce({ period, used: 0.4 });
    const first = guard.settle('a', 0.2);
    await vi.waitFor(() => expect(syncCache).toHaveBeenCalledTimes(1));
    await guard.settle('b', 0.2);
    expect(records.get(`user-floor:owner:${period}`)).toBe(0.4);
    releaseFirst();
    await first;
    expect(records.get(`user-floor:owner:${period}`)).toBe(0.4);
    await expect(
      guard.reserve({ ...request('c', 'owner', 0.2), period, userUsed: 0, userLimit: 0.5 }),
    ).rejects.toThrow('AI_CREDITS_EXHAUSTED');
  });

  it('settles zero-cost preflight without an Autumn debit or cache round trip', async () => {
    const { guard, records } = fixture();
    await guard.reserve(request('preflight'));
    debit.mockRejectedValueOnce(new Error('Autumn unavailable'));
    syncCache.mockRejectedValueOnce(new Error('cache unavailable'));
    await guard.settle('preflight', 0);
    expect(debit).not.toHaveBeenCalled();
    expect(syncCache).not.toHaveBeenCalled();
    expect(records.has('user-pending:owner')).toBe(false);
    expect(records.get('user:owner:no-reset')).toEqual({ used: 0, reserved: 0, active: 0 });
    await guard.reserve(request('next'));
  });
});
