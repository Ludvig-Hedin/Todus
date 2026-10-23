// What each usage meter means on the account's plan. Pure data, no I/O.
//
// Verified 2026-10-24 against developers.cloudflare.com (Workers, KV, Durable Objects, D1,
// Queues, R2, Workers AI, Workflows, Browser Run pricing and limits pages):
// - On Workers Free, Workers, KV, Durable Objects, D1, Queues, Workers AI and Workflows have
//   DAILY allowances that reset at 00:00 UTC. Going over makes requests fail. It never bills.
// - R2 has MONTHLY free amounts and bills beyond them, even on Free. It is the only real money
//   risk on a Free account.
// - On Workers Paid, the monthly amounts in meters.ts apply and overage bills.

import { METERS, type MeterKey } from './meters';

export type Plan = 'free' | 'paid';

export type Window = 'day' | 'month' | 'level';

export interface Allowance {
  label: string;
  /** Free amount in this window. */
  limit: number;
  window: Window;
  /** True when going over costs money. False when going over only makes requests fail. */
  billable: boolean;
  /** Estimated from another meter. Shown, never alerted on or enforced. */
  derived?: boolean;
}

const M = 1_000_000;

/** Pseudo-meter for Workers AI, which has its own daily allowance on both plans. */
export type AllowanceKey = MeterKey | 'ai_neurons';

const FREE_DAILY: Partial<Record<AllowanceKey, [string, number]>> = {
  workers_requests: ['Workers requests per day', 100_000],
  kv_reads: ['KV reads per day', 100_000],
  kv_writes: ['KV writes per day', 1_000],
  kv_deletes: ['KV deletes per day', 1_000],
  kv_lists: ['KV lists per day', 1_000],
  do_requests: ['Durable Objects requests per day', 100_000],
  do_duration_gbs: ['Durable Objects GB-s per day', 13_000],
  do_rows_read: ['Durable Objects rows read per day', 5 * M],
  do_rows_written: ['Durable Objects rows written per day', 100_000],
  d1_rows_read: ['D1 rows read per day', 5 * M],
  d1_rows_written: ['D1 rows written per day', 100_000],
  queue_ops: ['Queues operations per day', 10_000],
  workflows_steps: ['Workflows steps per day', 3_000],
  browser_hours: ['Browser Run hours per day', 10 / 60],
  ai_neurons: ['Workers AI neurons per day', 10_000],
};

const FREE_LEVELS: Partial<Record<MeterKey, [string, number]>> = {
  kv_storage_gb: ['KV storage GB', 1],
  do_sql_storage_gb: ['Durable Objects storage GB', 5],
  d1_storage_gb: ['D1 storage GB', 5],
};

/** The meters that bill on Free. Monthly; the guard reads a trailing 31 days to cover any cycle. */
const FREE_BILLABLE: MeterKey[] = ['r2_class_a', 'r2_class_b', 'r2_storage_gb'];

export function allowances(plan: Plan): Partial<Record<AllowanceKey, Allowance>> {
  const out: Partial<Record<AllowanceKey, Allowance>> = {};
  if (plan === 'free') {
    for (const [key, [label, limit]] of Object.entries(FREE_DAILY) as [AllowanceKey, [string, number]][]) {
      out[key] = { label, limit, window: 'day', billable: false };
    }
    for (const [key, [label, limit]] of Object.entries(FREE_LEVELS) as [MeterKey, [string, number]][]) {
      out[key] = { label, limit, window: 'level', billable: false };
    }
    for (const key of FREE_BILLABLE) {
      const spec = METERS[key];
      out[key] = { label: spec.label, limit: spec.included, window: spec.level ? 'level' : 'month', billable: true };
    }
    return out;
  }
  for (const [key, spec] of Object.entries(METERS) as [MeterKey, (typeof METERS)[MeterKey]][]) {
    out[key] = {
      label: spec.label,
      limit: spec.included,
      window: spec.level ? 'level' : 'month',
      billable: true,
      derived: spec.derived,
    };
  }
  out.ai_neurons = { label: 'Workers AI neurons per day', limit: 10_000, window: 'day', billable: true };
  return out;
}

export const parsePlan = (value: string | undefined): Plan => (value === 'paid' ? 'paid' : 'free');
