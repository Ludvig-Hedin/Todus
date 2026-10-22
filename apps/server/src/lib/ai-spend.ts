import { getCachedSubscription, refreshSubscriptionCache } from './billing';
import { getContext } from 'hono/context-storage';
import type { HonoContext } from '../ctx';
import { env } from '../env';

export function currentAiUserId(explicit?: string): string {
  if (explicit) return explicit;
  try {
    const id = getContext<HonoContext>().get('sessionUser')?.id;
    if (id) return id;
  } catch {
    /* Background work must supply its owner. */
  }
  throw new Error('AI_USER_REQUIRED');
}

export async function reserveAiSpend(options: {
  userId?: string;
  kind: string;
  maxCostUsd: number;
}): Promise<{ settle: (cost?: number) => Promise<void> }> {
  // Local Miniflare storage cannot share the production ledger. Never spend
  // against an independent local budget; use mocks for local verification.
  if (env.NODE_ENV === 'local') throw new Error('AI_PAID_LOCAL_DISABLED');
  const userId = currentAiUserId(options.userId);
  if (!env.AI_SPEND_GUARD) throw new Error('AI_BUDGET_NOT_CONFIGURED');
  let subscription = await getCachedSubscription(userId);
  if (!subscription.aiUsageUnlimited && subscription.aiUsageLimit === 0) {
    subscription = await refreshSubscriptionCache(userId);
  }
  if (subscription.aiUsageResetAt && subscription.aiUsageResetAt.getTime() <= Date.now()) {
    subscription = await refreshSubscriptionCache(userId);
    if (subscription.aiUsageResetAt && subscription.aiUsageResetAt.getTime() <= Date.now())
      throw new Error('AI_CREDITS_UNAVAILABLE');
  }
  const id = crypto.randomUUID();
  const guard = env.AI_SPEND_GUARD.get(env.AI_SPEND_GUARD.idFromName('app'));
  await guard.reserve({
    id,
    userId,
    period: subscription.aiUsageResetAt?.toISOString() ?? 'no-reset',
    userUsed: subscription.aiUsageUsed,
    userLimit: subscription.aiUsageUnlimited ? Number.MAX_SAFE_INTEGER : subscription.aiUsageLimit,
    maximum: options.maxCostUsd,
    // Owner-approved hard ceilings. Configuration may only lower them.
    daily: Math.min(20, positiveLimit(env.AI_DAILY_BUDGET_USD, 20)),
    monthly: Math.min(50, positiveLimit(env.AI_MONTHLY_BUDGET_USD, 50)),
  });
  let settlement: Promise<void> | undefined;
  return {
    settle(cost) {
      return (settlement ??= (async () => {
        const actual =
          cost !== undefined && Number.isFinite(cost) && cost >= 0 ? cost : options.maxCostUsd;
        await guard.settle(id, actual);
      })());
    },
  };
}

function positiveLimit(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('AI_BUDGET_CONFIGURATION_INVALID');
  return parsed;
}

export async function withAiSpend<T>(
  options: { userId?: string; kind: string; maxCostUsd: number },
  run: () => Promise<T>,
): Promise<T> {
  const reservation = await reserveAiSpend(options);
  try {
    return await run();
  } finally {
    await reservation.settle();
  }
}
