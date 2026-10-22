import { assertBudgetAdmission, emptyBudgetAccount } from './ai-budget-ledger';
import { describe, expect, it } from 'vitest';

describe('AI spend admission', () => {
  const limits = { daily: 20, monthly: 50, user: 7.5 };
  const accounts = () =>
    [emptyBudgetAccount(), emptyBudgetAccount(), emptyBudgetAccount()] as const;
  it('counts simultaneous reservations against each hard limit', () => {
    const ledger = [...accounts()] as Parameters<typeof assertBudgetAdmission>[0];
    ledger[0].used = 19.9;
    ledger[0].reserved = 0.09;
    expect(() => assertBudgetAdmission(ledger, limits, 0.02)).toThrow('AI_APP_BUDGET_EXHAUSTED');
    ledger[0].used = 0;
    ledger[1].used = 49.99;
    expect(() => assertBudgetAdmission(ledger, limits, 0.02)).toThrow('AI_APP_BUDGET_EXHAUSTED');
  });
  it('never treats zero credits or malformed costs as permission', () => {
    const ledger = [...accounts()] as Parameters<typeof assertBudgetAdmission>[0];
    expect(() => assertBudgetAdmission(ledger, { ...limits, user: 0 }, 0.01)).toThrow(
      'AI_CREDITS_EXHAUSTED',
    );
    for (const amount of [NaN, Infinity, -1, 0, 7]) {
      expect(() => assertBudgetAdmission(ledger, limits, amount)).toThrow();
    }
  });
  it('blocks concurrency even when tokens would be cheap', () => {
    const ledger = [...accounts()] as Parameters<typeof assertBudgetAdmission>[0];
    ledger[2].active = 2;
    expect(() => assertBudgetAdmission(ledger, limits, 0.001)).toThrow('AI_CONCURRENCY_LIMIT');
  });
});
