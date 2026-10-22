// Pure cost model for the Cloudflare budget guard. No I/O here so it can be unit tested.
//
// Prices and included amounts are the Workers Paid plan list prices (USD). They are only
// used to decide when to trip, so every rounding choice errs towards tripping early.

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

/** Workers AI is the only daily allowance: 10,000 neurons per UTC day, then $0.011 / 1,000. */
export const AI_DAILY_FREE_NEURONS = 10_000;
export const AI_PRICE_PER_NEURON = 0.011 / 1000;

/** Estimate of log events per invocation (one invocation log plus console lines). */
export const LOG_EVENTS_PER_REQUEST = 10;

export type Usage = Partial<Record<MeterKey, number>>;

export interface GuardConfig {
  /** Trip when any monthly meter reaches this share of its included amount. */
  quotaTripFraction: number;
  /** Trip when stored data reaches this share of its free amount. */
  levelTripFraction: number;
  /** Trip when the estimated charge above the plan reaches this many USD. */
  tripOverageUsd: number;
  /** Trip when one trailing hour uses this share of a monthly allowance. */
  hourlyBurstFraction: number;
  /** Trip when Workers AI neurons in one trailing hour exceed this. */
  aiHourlyNeuronLimit: number;
  /** Trip after this many consecutive hard failures (bad token, changed schema). */
  failTripCount: number;
}

export const DEFAULT_CONFIG: GuardConfig = {
  quotaTripFraction: 0.8,
  levelTripFraction: 0.95,
  tripOverageUsd: 0.5,
  hourlyBurstFraction: 0.01,
  aiHourlyNeuronLimit: 20_000,
  failTripCount: 5,
};

export interface Snapshot {
  /** Usage over the trailing 31 days (covers any billing period that started in that time). */
  window: Usage;
  /** Usage in the current and previous clock hour (one to two hours). */
  hour: Usage;
  /** Workers AI neurons per UTC day over the trailing 31 days. */
  aiNeuronsByDay: number[];
  /** Workers AI neurons over the trailing hour. */
  aiNeuronsHour: number;
}

export interface Decision {
  trip: boolean;
  reasons: string[];
  overageUsd: number;
  worstFraction: { key: string; fraction: number };
}

export function overageUsd(snapshot: Snapshot): number {
  let total = 0;
  for (const key of Object.keys(METERS) as MeterKey[]) {
    const spec = METERS[key];
    const value = snapshot.window[key] ?? 0;
    total += Math.max(0, value - spec.included) * spec.pricePerUnit;
  }
  for (const neurons of snapshot.aiNeuronsByDay) {
    total += Math.max(0, neurons - AI_DAILY_FREE_NEURONS) * AI_PRICE_PER_NEURON;
  }
  return total;
}

export function decide(snapshot: Snapshot, config: GuardConfig = DEFAULT_CONFIG): Decision {
  const reasons: string[] = [];
  let worst = { key: 'none', fraction: 0 };

  for (const key of Object.keys(METERS) as MeterKey[]) {
    const spec = METERS[key];
    const value = snapshot.window[key] ?? 0;
    if (!Number.isFinite(value) || value < 0) {
      reasons.push(`${key}: unreadable value ${value}`);
      continue;
    }
    const fraction = value / spec.included;
    if (fraction > worst.fraction) worst = { key, fraction };
    if (spec.derived) continue;
    if (spec.level) {
      if (fraction >= config.levelTripFraction) reasons.push(`${key}: ${pct(fraction)} of the free amount`);
      continue;
    }
    if (fraction >= config.quotaTripFraction) {
      reasons.push(`${key}: ${pct(fraction)} of the monthly allowance`);
    }
    const hourValue = snapshot.hour[key] ?? 0;
    if (!Number.isFinite(hourValue) || hourValue < 0) {
      reasons.push(`${key}: unreadable hourly value ${hourValue}`);
    } else if (hourValue >= spec.included * config.hourlyBurstFraction) {
      reasons.push(`${key}: ${pct(hourValue / spec.included)} of the monthly allowance in one hour`);
    }
  }

  const aiToday = snapshot.aiNeuronsByDay.length ? Math.max(...snapshot.aiNeuronsByDay) : 0;
  const aiFraction = aiToday / AI_DAILY_FREE_NEURONS;
  if (aiFraction > worst.fraction) worst = { key: 'workers_ai_neurons_day', fraction: aiFraction };
  if (!Number.isFinite(snapshot.aiNeuronsHour) || snapshot.aiNeuronsHour < 0) {
    reasons.push(`workers_ai: unreadable hourly value ${snapshot.aiNeuronsHour}`);
  } else if (snapshot.aiNeuronsHour >= config.aiHourlyNeuronLimit) {
    reasons.push(`workers_ai: ${snapshot.aiNeuronsHour} neurons in one hour`);
  }

  const overage = overageUsd(snapshot);
  if (!Number.isFinite(overage)) {
    reasons.push('estimated overage is not a number');
  } else if (overage >= config.tripOverageUsd) {
    reasons.push(`estimated charge above the plan is $${overage.toFixed(2)}`);
  }

  return { trip: reasons.length > 0, reasons, overageUsd: overage, worstFraction: worst };
}

function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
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
