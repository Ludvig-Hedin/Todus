export type BudgetAccount = { used: number; reserved: number; active: number };
export type BudgetLimits = { daily: number; monthly: number; user: number };
export const emptyBudgetAccount = (): BudgetAccount => ({ used: 0, reserved: 0, active: 0 });

export function assertBudgetAdmission(
  accounts: [BudgetAccount, BudgetAccount, BudgetAccount],
  limits: BudgetLimits,
  cost: number,
): void {
  if (!Number.isFinite(cost) || cost <= 0 || cost > 6) throw new Error('AI_REQUEST_LIMIT');
  const caps = [limits.daily, limits.monthly, limits.user];
  for (let i = 0; i < accounts.length; i++) {
    const account = accounts[i]!;
    if (
      ![account.used, account.reserved, account.active].every(
        (value) => Number.isFinite(value) && value >= 0,
      )
    ) {
      throw new Error('AI_BUDGET_STATE_INVALID');
    }
    const cap = caps[i]!;
    if (
      !Number.isFinite(cap) ||
      cap < 0 ||
      accounts[i]!.used + accounts[i]!.reserved + cost > cap
    ) {
      throw new Error(i === 2 ? 'AI_CREDITS_EXHAUSTED' : 'AI_APP_BUDGET_EXHAUSTED');
    }
  }
  if (accounts[2].active >= 2 || accounts[0].active >= 10) throw new Error('AI_CONCURRENCY_LIMIT');
}
