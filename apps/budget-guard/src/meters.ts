// Pure cost model for the Cloudflare budget guard. No I/O here so it can be unit tested.
//
// Prices and included amounts are the Workers Paid plan list prices (USD). plan.ts says which
// of them apply to the account's plan.

export type MeterKey =
  | 'workers_requests'
  | 'workers_cpu_ms'
  | 'workers_logs_events'
  | 'do_requests'
  | 'do_duration_gbs'
  | 'do_rows_read'
  | 'do_rows_written'
  | 'do_kv_read_units'
  | 'do_kv_write_units'
  | 'do_kv_deletes'
  | 'do_sql_storage_gb'
  | 'do_kv_storage_gb'
  | 'kv_reads'
  | 'kv_writes'
  | 'kv_deletes'
  | 'kv_lists'
  | 'kv_storage_gb'
  | 'queue_ops'
  | 'r2_class_a'
  | 'r2_class_b'
  | 'r2_storage_gb'
  | 'vectorize_queried_dims'
  | 'vectorize_stored_dims'
  | 'd1_rows_read'
  | 'd1_rows_written'
  | 'd1_storage_gb'
  | 'workflows_cpu_ms'
  | 'workflows_steps'
  | 'browser_hours'
  | 'containers_vcpu_s';

export interface MeterSpec {
  label: string;
  /** Amount included in the monthly plan before any charge. */
  included: number;
  /** USD charged per unit above `included`. */
  pricePerUnit: number;
  /**
   * Storage-style meters are a level (GB held), not a running total. Cutting traffic stops them
   * growing but does not shrink them, so they trip later (levelTripFraction) and have no burst rule.
   */
  level?: boolean;
  /** Estimated from another meter, whose own rules already cover it. Dollar rule only. */
  derived?: boolean;
}

const M = 1_000_000;

export const METERS: Record<MeterKey, MeterSpec> = {
  workers_requests: { label: 'Workers + Pages Functions requests', included: 10 * M, pricePerUnit: 0.3 / M },
  workers_cpu_ms: { label: 'Workers CPU ms', included: 30 * M, pricePerUnit: 0.02 / M },
  // No analytics dataset exists for log events, so it is estimated from requests.
  workers_logs_events: { label: 'Workers Logs events (estimated)', included: 20 * M, pricePerUnit: 0.6 / M, derived: true },
  do_requests: { label: 'Durable Objects requests', included: 1 * M, pricePerUnit: 0.15 / M },
  do_duration_gbs: { label: 'Durable Objects duration GB-s', included: 400_000, pricePerUnit: 12.5 / M },
  do_rows_read: { label: 'Durable Objects SQLite rows read', included: 25_000 * M, pricePerUnit: 0.001 / M },
  do_rows_written: { label: 'Durable Objects SQLite rows written', included: 50 * M, pricePerUnit: 1 / M },
  do_kv_read_units: { label: 'Durable Objects KV read units', included: 1 * M, pricePerUnit: 0.2 / M },
  do_kv_write_units: { label: 'Durable Objects KV write units', included: 1 * M, pricePerUnit: 1 / M },
  do_kv_deletes: { label: 'Durable Objects KV deletes', included: 1 * M, pricePerUnit: 1 / M },
  do_sql_storage_gb: { label: 'Durable Objects SQLite storage GB', included: 5, pricePerUnit: 0.2, level: true },
  do_kv_storage_gb: { label: 'Durable Objects KV storage GB', included: 1, pricePerUnit: 0.2, level: true },
  kv_reads: { label: 'KV reads', included: 10 * M, pricePerUnit: 0.5 / M },
  kv_writes: { label: 'KV writes', included: 1 * M, pricePerUnit: 5 / M },
  kv_deletes: { label: 'KV deletes', included: 1 * M, pricePerUnit: 5 / M },
  kv_lists: { label: 'KV lists', included: 1 * M, pricePerUnit: 5 / M },
  kv_storage_gb: { label: 'KV storage GB', included: 1, pricePerUnit: 0.5, level: true },
  queue_ops: { label: 'Queues operations', included: 1 * M, pricePerUnit: 0.4 / M },
  r2_class_a: { label: 'R2 Class A operations', included: 1 * M, pricePerUnit: 4.5 / M },
  r2_class_b: { label: 'R2 Class B operations', included: 10 * M, pricePerUnit: 0.36 / M },
  r2_storage_gb: { label: 'R2 storage GB', included: 10, pricePerUnit: 0.015, level: true },
  vectorize_queried_dims: { label: 'Vectorize queried dimensions', included: 50 * M, pricePerUnit: 0.01 / M },
  vectorize_stored_dims: { label: 'Vectorize stored dimensions', included: 10 * M, pricePerUnit: 0.05 / (100 * M), level: true },
  d1_rows_read: { label: 'D1 rows read', included: 25_000 * M, pricePerUnit: 0.001 / M },
  d1_rows_written: { label: 'D1 rows written', included: 50 * M, pricePerUnit: 1 / M },
  d1_storage_gb: { label: 'D1 storage GB', included: 5, pricePerUnit: 0.75, level: true },
  // Workflows bill as Workers CPU; counted separately so it is never missed.
  workflows_cpu_ms: { label: 'Workflows CPU ms', included: 30 * M, pricePerUnit: 0.02 / M },
  workflows_steps: { label: 'Workflows steps', included: 500_000, pricePerUnit: 0.8 / 100_000 },
  browser_hours: { label: 'Browser Rendering hours', included: 10, pricePerUnit: 0.09 },
  containers_vcpu_s: { label: 'Containers vCPU seconds', included: 375 * 60, pricePerUnit: 0.00002 },
};

export type Service = 'workers' | 'durable_objects' | 'kv' | 'd1' | 'r2' | 'queues' | 'workflows' | 'ai' | 'vectorize' | 'browser' | 'containers';

export const SERVICE_OF: Record<MeterKey, Service> = {
  workers_requests: 'workers',
  workers_cpu_ms: 'workers',
  workers_logs_events: 'workers',
  do_requests: 'durable_objects',
  do_duration_gbs: 'durable_objects',
  do_rows_read: 'durable_objects',
  do_rows_written: 'durable_objects',
  do_kv_read_units: 'durable_objects',
  do_kv_write_units: 'durable_objects',
  do_kv_deletes: 'durable_objects',
  do_sql_storage_gb: 'durable_objects',
  do_kv_storage_gb: 'durable_objects',
  kv_reads: 'kv',
  kv_writes: 'kv',
  kv_deletes: 'kv',
  kv_lists: 'kv',
  kv_storage_gb: 'kv',
  queue_ops: 'queues',
  r2_class_a: 'r2',
  r2_class_b: 'r2',
  r2_storage_gb: 'r2',
  vectorize_queried_dims: 'vectorize',
  vectorize_stored_dims: 'vectorize',
  d1_rows_read: 'd1',
  d1_rows_written: 'd1',
  d1_storage_gb: 'd1',
  workflows_cpu_ms: 'workflows',
  workflows_steps: 'workflows',
  browser_hours: 'browser',
  containers_vcpu_s: 'containers',
};

export interface Cost {
  total: number;
  byService: Partial<Record<Service, number>>;
}

/**
 * Charge above the included amounts for a usage total. `billable` limits it to the meters that
 * bill on the account's plan. Workers AI is billed per UTC day above its daily allowance.
 */
export function costOf(usage: Usage, aiNeuronsByDay: number[], billable: (key: MeterKey) => boolean, aiBillable: boolean): Cost {
  const byService: Partial<Record<Service, number>> = {};
  let total = 0;
  for (const key of Object.keys(METERS) as MeterKey[]) {
    if (!billable(key)) continue;
    const spec = METERS[key];
    const charge = Math.max(0, (usage[key] ?? 0) - spec.included) * spec.pricePerUnit;
    if (charge > 0) {
      byService[SERVICE_OF[key]] = (byService[SERVICE_OF[key]] ?? 0) + charge;
      total += charge;
    }
  }
  if (aiBillable) {
    for (const neurons of aiNeuronsByDay) {
      const charge = Math.max(0, neurons - AI_DAILY_FREE_NEURONS) * AI_PRICE_PER_NEURON;
      if (charge > 0) {
        byService.ai = (byService.ai ?? 0) + charge;
        total += charge;
      }
    }
  }
  return { total, byService };
}

/** Workers AI is the only daily allowance: 10,000 neurons per UTC day, then $0.011 / 1,000. */
export const AI_DAILY_FREE_NEURONS = 10_000;
export const AI_PRICE_PER_NEURON = 0.011 / 1000;

/**
 * Estimate of billable Workers Logs events per request: the invocation log itself. There is no
 * analytics dataset for log events; console lines add more on Workers with logs enabled. A
 * higher guess (10 was used before) made ordinary traffic look like a three-figure bill.
 */
export const LOG_EVENTS_PER_REQUEST = 1;

export type Usage = Partial<Record<MeterKey, number>>;

export interface Snapshot {
  /** When the usage was read. */
  at: string;
  /** Usage over the trailing 31 days (covers any billing period that started in that time). */
  window: Usage;
  /** Usage since 00:00 UTC today, when the Free daily allowances reset. */
  day: Usage;
  /** Usage in the current and previous clock hour. */
  hour: Usage;
  /** Real length of the `hour` span in hours (between 1 and 2), for rates. */
  hourSpan: number;
  /** Workers AI neurons per UTC day over the trailing 31 days. */
  aiNeuronsByDay: number[];
  /** Workers AI neurons since 00:00 UTC today. */
  aiNeuronsToday: number;
  /** Workers AI neurons in the `hour` span. */
  aiNeuronsHour: number;
}

/**
 * Estimated charge above the plan over the trailing 31 days. `billable` limits the sum to the
 * meters that can bill on the account's plan (on Free: R2 only).
 */
export function overageUsd(snapshot: Snapshot, billable?: (key: MeterKey) => boolean, aiBillable = true): number {
  let total = 0;
  for (const key of Object.keys(METERS) as MeterKey[]) {
    if (billable && !billable(key)) continue;
    const spec = METERS[key];
    const value = snapshot.window[key] ?? 0;
    total += Math.max(0, value - spec.included) * spec.pricePerUnit;
  }
  if (aiBillable) {
    for (const neurons of snapshot.aiNeuronsByDay) {
      total += Math.max(0, neurons - AI_DAILY_FREE_NEURONS) * AI_PRICE_PER_NEURON;
    }
  }
  return total;
}

// R2 operation classes. Anything not listed as Class B or free is billed as Class A,
// the most expensive class, so an unknown operation can only make the guard trip earlier.
const R2_CLASS_B = new Set([
  'HeadBucket',
  'HeadObject',
  'GetObject',
  'UsageSummary',
  'GetBucketEncryption',
  'GetBucketLocation',
  'GetBucketCors',
  'GetBucketLifecycleConfiguration',
]);
const R2_FREE = new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload']);

export function r2Class(actionType: string): 'a' | 'b' | 'free' {
  if (R2_FREE.has(actionType)) return 'free';
  if (R2_CLASS_B.has(actionType)) return 'b';
  return 'a';
}

// KV action types. Unknown types count as writes, the most expensive operation.
export function kvMeter(actionType: string): MeterKey {
  switch (actionType) {
    case 'read':
      return 'kv_reads';
    case 'list':
      return 'kv_lists';
    case 'delete':
      return 'kv_deletes';
    default:
      return 'kv_writes';
  }
}
