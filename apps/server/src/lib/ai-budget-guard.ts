import {
  syncCreditDebitCache,
  trackCreditsUsed,
  type CreditDebitIntent,
  type CreditDebitReceipt,
} from './billing';
import { assertBudgetAdmission, emptyBudgetAccount, type BudgetAccount } from './ai-budget-ledger';
import { DurableObject } from 'cloudflare:workers';
import type { ZeroEnv } from '../env';

type Reservation = {
  userId: string;
  period: string;
  keys: [string, string, string];
  maximum: number;
  expires: number;
};

type PendingDebit = CreditDebitIntent & {
  reservedPeriod: string;
  attempted: boolean;
  nextAttempt: number;
  receipt?: CreditDebitReceipt;
};

const retryKey = (debit: PendingDebit) =>
  `debit-retry:${debit.nextAttempt}:${debit.idempotencyKey}`;
const validPeriod = (period: string): boolean =>
  period === 'no-reset' ||
  (Number.isFinite(Date.parse(period)) && new Date(period).toISOString() === period);

/** A single durable object serializes app-wide and per-user admission together. */
export class AISpendGuard extends DurableObject<ZeroEnv> {
  private readonly reconciliations = new Map<string, Promise<void>>();
  async reserve(input: {
    id: string;
    userId: string;
    period: string;
    userUsed: number;
    userLimit: number;
    maximum: number;
    daily: number;
    monthly: number;
  }): Promise<void> {
    const now = new Date();
    const keys: [string, string, string] = [
      `day:${now.toISOString().slice(0, 10)}`,
      `month:${now.toISOString().slice(0, 7)}`,
      `user:${input.userId}:${input.period}`,
    ];
    await this.ctx.storage.transaction(async (tx) => {
      if (await tx.get<boolean>('blocked')) throw new Error('AI_BUDGET_RECONCILIATION_REQUIRED');
      if (
        !validPeriod(input.period) ||
        (input.period !== 'no-reset' && Date.parse(input.period) <= Date.now())
      )
        throw new Error('AI_CREDITS_PERIOD_STALE');
      const previousPeriod = await tx.get<string>(`user-period:${input.userId}`);
      if (previousPeriod && previousPeriod !== keys[2]) {
        const prefix = `user:${input.userId}:`;
        const previous = previousPeriod.slice(prefix.length);
        if (
          !previousPeriod.startsWith(prefix) ||
          !validPeriod(previous) ||
          (previous !== 'no-reset' &&
            (input.period === 'no-reset' || Date.parse(input.period) < Date.parse(previous)))
        )
          throw new Error('AI_CREDITS_PERIOD_STALE');
      }
      // Legacy unscoped debt cannot safely be assigned to any later allowance.
      if (
        ((await tx.get<number>(`user-debt:${input.userId}`)) ?? 0) > 0 ||
        ((await tx.get<number>(`user-pending:${input.userId}`)) ?? 0) > 0
      )
        throw new Error('AI_BILLING_RECONCILIATION_REQUIRED');
      if (
        (await tx.get(`request:${input.id}`)) ||
        (await tx.get(`debit:${input.id}`)) ||
        (await tx.get(`settled:${input.id}`))
      )
        throw new Error('AI_DUPLICATE_REQUEST');
      const accounts = (await Promise.all(
        keys.map(async (key) => (await tx.get<BudgetAccount>(key)) ?? emptyBudgetAccount()),
      )) as [BudgetAccount, BudgetAccount, BudgetAccount];
      const globalActive = (await tx.get<number>('active')) ?? 0;
      accounts[0].active = globalActive;
      const userActive = (await tx.get<number>(`user-active:${input.userId}`)) ?? 0;
      accounts[2].active = userActive;
      // Old-period work can still incur cost after midnight. Carry its reserved
      // maximum into admission until settlement charges both affected periods.
      const pending = await tx.list<Reservation>({ prefix: 'request:', limit: 10 });
      const carry = [0, 0, 0];
      for (const reservation of pending.values())
        for (let i = 0; i < 2; i++) {
          if (reservation.keys[i] !== keys[i]) carry[i]! += reservation.maximum;
        }
      for (const reservation of pending.values())
        if (reservation.userId === input.userId && reservation.keys[2] !== keys[2])
          carry[2]! += reservation.maximum;
      for (let i = 0; i < 3; i++) accounts[i]!.reserved += carry[i]!;
      const aggregateFloor =
        (await tx.get<number>(`user-floor:${input.userId}:${input.period}`)) ?? 0;
      accounts[2].used = Math.max(accounts[2].used, input.userUsed, aggregateFloor);
      assertBudgetAdmission(
        accounts,
        { daily: input.daily, monthly: input.monthly, user: input.userLimit },
        input.maximum,
      );
      for (let i = 0; i < 3; i++) accounts[i]!.reserved -= carry[i]!;
      await tx.put(`user-period:${input.userId}`, keys[2]);
      const minuteKey = `rate:${input.userId}`;
      const minute = now.toISOString().slice(0, 16);
      const previous = await tx.get<{ minute: string; count: number }>(minuteKey);
      const rate = previous?.minute === minute ? previous.count : 0;
      if (rate >= 20) throw new Error('AI_RATE_LIMIT');
      await tx.put(minuteKey, { minute, count: rate + 1 });
      await tx.put('active', globalActive + 1);
      await tx.put(`user-active:${input.userId}`, userActive + 1);
      for (let i = 0; i < keys.length; i++) {
        accounts[i]!.reserved += input.maximum;
        accounts[i]!.active += 1;
        await tx.put(keys[i]!, accounts[i]!);
      }
      await tx.put(`request:${input.id}`, {
        userId: input.userId,
        period: input.period,
        keys,
        maximum: input.maximum,
        expires: Date.now() + 6 * 60_000,
      } satisfies Reservation);
    });
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 6 * 60_000);
  }

  async putResponseState(key: string, items: Record<string, unknown>[]): Promise<void> {
    if (!key.startsWith('ai-response:') || JSON.stringify(items).length > 120_000)
      throw new Error('AI_RESPONSE_STATE_LIMIT');
    const expires = Date.now() + 30 * 60_000;
    await this.ctx.storage.transaction(async (tx) => {
      await tx.put(`response:${key}`, { items, expires });
      await tx.put(`response-expiry:${expires}:${key}`, `response:${key}`);
    });
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  async getResponseState(key: string): Promise<Record<string, unknown>[] | null> {
    const state = await this.ctx.storage.get<{ items: Record<string, unknown>[]; expires: number }>(
      `response:${key}`,
    );
    if (!state || state.expires <= Date.now()) return null;
    return state.items;
  }

  async alarm(): Promise<void> {
    // List tiny expiry pointers; never materialize a batch of encrypted outputs.
    const states = await this.ctx.storage.list<string>({ prefix: 'response-expiry:', limit: 100 });
    for (const [index, key] of states) {
      if (Number(index.split(':')[1]) > Date.now()) break;
      await this.ctx.storage.transaction(async (tx) => {
        const state = await tx.get<{ expires: number }>(key);
        if (state && state.expires <= Date.now()) await tx.delete(key);
        await tx.delete(index);
      });
    }
    const records = await this.ctx.storage.list<Reservation>({ prefix: 'request:', limit: 1000 });
    for (const [key, reservation] of records) {
      if (reservation.expires <= Date.now()) {
        try {
          await this.settle(key.slice('request:'.length));
        } catch {
          /* The durable pending debit retains this user's liability. */
        }
      }
    }
    const retries = await this.ctx.storage.list<string>({ prefix: 'debit-retry:', limit: 10 });
    for (const [key, id] of retries) {
      if (Number(key.split(':')[1]) > Date.now()) break;
      try {
        await this.reconcileDebit(id);
      } catch {
        /* An unavailable or ambiguous receipt must keep admission closed. */
      }
    }
    const pending = await this.ctx.storage.list({ prefix: 'request:', limit: 1 });
    const debits = await this.ctx.storage.list({ prefix: 'debit:', limit: 1 });
    if (pending.size > 0 || states.size > 0 || debits.size > 0)
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  async settle(id: string, actual?: number): Promise<void> {
    await this.ctx.storage.transaction(async (tx) => {
      const record = await tx.get<Reservation>(`request:${id}`);
      if (!record) return;
      await tx.put('active', Math.max(0, ((await tx.get<number>('active')) ?? 0) - 1));
      await tx.put(
        `user-active:${record.userId}`,
        Math.max(0, ((await tx.get<number>(`user-active:${record.userId}`)) ?? 0) - 1),
      );
      // Missing/invalid usage never refunds an unverified paid request.
      const cost =
        actual !== undefined && Number.isFinite(actual) && actual >= 0 ? actual : record.maximum;
      if (cost > record.maximum) await tx.put('blocked', true);
      for (const key of record.keys) {
        const account = await tx.get<BudgetAccount>(key);
        if (!account) throw new Error('AI_BUDGET_STATE_MISSING');
        account.reserved = Math.max(0, account.reserved - record.maximum);
        account.used += cost;
        account.active = Math.max(0, account.active - 1);
        await tx.put(key, account);
      }
      const now = new Date().toISOString();
      const current = [`day:${now.slice(0, 10)}`, `month:${now.slice(0, 7)}`];
      for (let i = 0; i < current.length; i++)
        if (current[i] !== record.keys[i]) {
          const account = (await tx.get<BudgetAccount>(current[i]!)) ?? emptyBudgetAccount();
          account.used += cost;
          await tx.put(current[i]!, account);
        }
      if (cost === 0) {
        // Admission-only preflight has no liability or external debit to prove.
        await tx.put(`settled:${id}`, {
          id,
          userId: record.userId,
          value: 0,
          timestamp: Date.now(),
          periods: [],
          unlimited: false,
        } satisfies CreditDebitReceipt);
        await tx.delete(`request:${id}`);
        return;
      }
      // This immutable intent survives Worker loss before, during or after Autumn.
      // Until a receipt proves the actual deduction periods, block just this user.
      const debit: PendingDebit = {
        userId: record.userId,
        credits: cost,
        idempotencyKey: id,
        timestamp: Date.now(),
        reservedPeriod: record.period,
        attempted: false,
        nextAttempt: Date.now(),
      };
      await tx.put(`debit:${id}`, debit);
      await tx.put(retryKey(debit), id);
      await tx.put(
        `user-pending:${record.userId}`,
        ((await tx.get<number>(`user-pending:${record.userId}`)) ?? 0) + 1,
      );
      await tx.delete(`request:${id}`);
    });
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    await this.reconcileDebit(id);
  }

  private reconcileDebit(id: string): Promise<void> {
    const active = this.reconciliations.get(id);
    if (active) return active;
    const work = this.confirmDebit(id).finally(() => this.reconciliations.delete(id));
    this.reconciliations.set(id, work);
    return work;
  }

  private async confirmDebit(id: string): Promise<void> {
    const attempt = await this.ctx.storage.transaction(async (tx) => {
      const debit = await tx.get<PendingDebit>(`debit:${id}`);
      if (!debit) return null;
      const reconcileOnly = debit.attempted;
      await tx.delete(retryKey(debit));
      debit.attempted = true;
      debit.nextAttempt = Date.now() + 60_000;
      // Persist before dispatch. A restart can only look up this exact event,
      // never issue a potentially duplicate charge after idempotency expires.
      await tx.put(`debit:${id}`, debit);
      await tx.put(retryKey(debit), id);
      return { debit, reconcileOnly };
    });
    if (!attempt) return;
    let receipt = attempt.debit.receipt;
    if (!receipt) {
      receipt = await trackCreditsUsed({
        ...attempt.debit,
        reconcileOnly: attempt.reconcileOnly,
        deferCache: true,
      });
      await this.ctx.storage.transaction(async (tx) => {
        const debit = await tx.get<PendingDebit>(`debit:${id}`);
        if (!debit) throw new Error('AI_BILLING_RECEIPT_INVALID');
        debit.receipt = receipt;
        await tx.put(`debit:${id}`, debit);
      });
    }
    // Persist proof before cache work, including unlimited receipts which cannot
    // be reconstructed from an event with empty deductions after Worker loss.
    const confirmed = receipt;
    const snapshot = await syncCreditDebitCache(attempt.debit.userId);
    await this.ctx.storage.transaction(async (tx) => {
      const debit = await tx.get<PendingDebit>(`debit:${id}`);
      if (!debit) return;
      if (
        confirmed.id !== id ||
        confirmed.userId !== debit.userId ||
        confirmed.value !== debit.credits ||
        confirmed.timestamp !== debit.timestamp
      )
        throw new Error('AI_BILLING_RECEIPT_INVALID');
      const snapshotKey = `user:${debit.userId}:${snapshot.period}`;
      const previousKey = await tx.get<string>(`user-period:${debit.userId}`);
      const previous = previousKey?.slice(`user:${debit.userId}:`.length);
      if (
        !validPeriod(snapshot.period) ||
        (snapshot.period !== 'no-reset' && Date.parse(snapshot.period) <= Date.now()) ||
        (previous &&
          previous !== 'no-reset' &&
          (snapshot.period === 'no-reset' || Date.parse(snapshot.period) < Date.parse(previous)))
      )
        throw new Error('AI_CREDITS_PERIOD_STALE');
      // Personal settlement was provisional while admission stayed closed.
      // Replace it with proven deductions, including rollover/multiple grants.
      // Global provider cost remains settled exactly once regardless of billing.
      const originalKey = `user:${debit.userId}:${debit.reservedPeriod}`;
      const original = await tx.get<BudgetAccount>(originalKey);
      if (!original) throw new Error('AI_BUDGET_STATE_MISSING');
      original.used = Math.max(0, original.used - debit.credits);
      await tx.put(originalKey, original);
      for (const deduction of confirmed.periods) {
        const key = `user:${debit.userId}:${deduction.period}`;
        const account = (await tx.get<BudgetAccount>(key)) ?? emptyBudgetAccount();
        account.used += deduction.value;
        await tx.put(key, account);
      }
      // This aggregate floor includes every grant behind the cached allowance.
      // A delayed cache refresh/read can never lower it after admission reopens.
      const floorKey = `user-floor:${debit.userId}:${snapshot.period}`;
      const floor = (await tx.get<number>(floorKey)) ?? 0;
      await tx.put(floorKey, Math.max(floor, snapshot.used));
      await tx.put(`user-period:${debit.userId}`, snapshotKey);
      await tx.put(`settled:${id}`, confirmed satisfies CreditDebitReceipt);
      await tx.delete(retryKey(debit));
      await tx.delete(`debit:${id}`);
      await tx.put(
        `user-pending:${debit.userId}`,
        Math.max(0, ((await tx.get<number>(`user-pending:${debit.userId}`)) ?? 0) - 1),
      );
    });
  }
}
