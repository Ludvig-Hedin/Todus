import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  settle: vi.fn(),
  cached: vi.fn(),
  refresh: vi.fn(),
  env: {
    NODE_ENV: 'production',
    AI_DAILY_BUDGET_USD: '30',
    AI_MONTHLY_BUDGET_USD: '60',
    AI_SPEND_GUARD: {} as unknown,
  },
}));
vi.mock('../env', () => ({ env: mocks.env }));
vi.mock('./billing', () => ({
  getCachedSubscription: mocks.cached,
  refreshSubscriptionCache: mocks.refresh,
}));
vi.mock('hono/context-storage', () => ({
  getContext: () => {
    throw new Error('no request');
  },
}));
import { reserveAiSpend } from './ai-spend';

const subscription = () => ({
  plan: 'pro',
  subscriptionStatus: 'active',
  aiUsageUsed: 0,
  aiUsageLimit: 10,
  aiUsageResetAt: null,
  aiUsageRemaining: 10,
  aiUsageUnlimited: false,
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.NODE_ENV = 'production';
  mocks.env.AI_SPEND_GUARD = {
    idFromName: () => 'app',
    get: () => ({ reserve: mocks.reserve, settle: mocks.settle }),
  };
  mocks.cached.mockResolvedValue(subscription());
  mocks.reserve.mockResolvedValue(undefined);
  mocks.settle.mockResolvedValue(undefined);
});

describe('paid AI admission and durable debit delegation', () => {
  it('retains the approved hard caps and settles through the guard exactly once', async () => {
    const reservation = await reserveAiSpend({ userId: 'owner', kind: 'chat', maxCostUsd: 0.5 });
    expect(mocks.reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'owner',
        period: 'no-reset',
        maximum: 0.5,
        daily: 20,
        monthly: 50,
      }),
    );
    await Promise.all([reservation.settle(0.2), reservation.settle(0.4)]);
    expect(mocks.settle).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith(expect.any(String), 0.2);
  });

  it('does not release a failed debit by starting a second external settlement', async () => {
    mocks.settle.mockRejectedValueOnce(new Error('AI_BILLING_RECONCILIATION_REQUIRED'));
    const reservation = await reserveAiSpend({ userId: 'owner', kind: 'chat', maxCostUsd: 0.5 });
    await expect(reservation.settle(0.2)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    await expect(reservation.settle(0.4)).rejects.toThrow('AI_BILLING_RECONCILIATION_REQUIRED');
    expect(mocks.settle).toHaveBeenCalledTimes(1);
  });

  it('rejects a still-expired subscription snapshot before any paid admission', async () => {
    const expired = { ...subscription(), aiUsageResetAt: new Date(Date.now() - 1000) };
    mocks.cached.mockResolvedValue(expired);
    mocks.refresh.mockResolvedValue(expired);
    await expect(
      reserveAiSpend({ userId: 'owner', kind: 'chat', maxCostUsd: 0.5 }),
    ).rejects.toThrow('AI_CREDITS_UNAVAILABLE');
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it('requires an authenticated owner and preserves the local paid-call prohibition', async () => {
    await expect(reserveAiSpend({ kind: 'chat', maxCostUsd: 0.5 })).rejects.toThrow(
      'AI_USER_REQUIRED',
    );
    mocks.env.NODE_ENV = 'local';
    await expect(
      reserveAiSpend({ userId: 'owner', kind: 'chat', maxCostUsd: 0.5 }),
    ).rejects.toThrow('AI_PAID_LOCAL_DISABLED');
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
});
