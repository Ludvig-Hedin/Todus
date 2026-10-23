// Monitoring: turns a usage snapshot into findings and decides which alerts to send.
// Pure functions, no I/O. Nothing here can change anything on the Cloudflare account.

import { overageUsd, type MeterKey, type Snapshot } from './meters';
import { allowances, type Allowance, type AllowanceKey, type Plan } from './plan';

/** Ordered from quiet to loud. `enforce` is only ever reached by meters that bill. */
export const LEVELS = ['ok', 'info', 'warning', 'critical', 'enforce'] as const;
export type Level = (typeof LEVELS)[number];
export const rank = (level: Level) => LEVELS.indexOf(level);

export interface Thresholds {
  info: number;
  warning: number;
  critical: number;
  /** Enforcement eligibility. Applies to billable meters only. */
  enforce: number;
  /** Estimated charge above the plan, in USD, that counts as `enforce`. */
  overageUsd: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  info: 0.5,
  warning: 0.75,
  critical: 0.9,
  enforce: 0.95,
  overageUsd: 0.5,
};

export interface Finding {
  key: AllowanceKey | 'overage_usd';
  label: string;
  window: Allowance['window'] | 'money';
  billable: boolean;
  value: number;
  limit: number;
  fraction: number;
  /** Daily meters only: where today ends at the current hourly rate. */
  projectedFraction?: number;
  level: Level;
}

export interface Assessment {
  at: string;
  plan: Plan;
  findings: Finding[];
  overageUsd: number;
  /** Highest level over all findings. */
  level: Level;
  /** Findings at `enforce` level. Empty means enforcement may not run. */
  enforceReasons: string[];
}

function levelOf(fraction: number, t: Thresholds, billable: boolean): Level {
  if (billable && fraction >= t.enforce) return 'enforce';
  if (fraction >= t.critical) return 'critical';
  if (fraction >= t.warning) return 'warning';
  if (fraction >= t.info) return 'info';
  return 'ok';
}

const hoursLeftToday = (now: Date) =>
  (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 3_600_000;

/**
 * Throws on any value that is not a finite, non-negative number. A bad number is a broken read,
 * handled as degraded monitoring. It is never read as zero and never as a breach.
 */
function valid(value: unknown, what: string): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`invalid usage value for ${what}: ${String(value)}`);
  }
  return value;
}

export function assess(snapshot: Snapshot, plan: Plan, t: Thresholds = DEFAULT_THRESHOLDS): Assessment {
  const now = new Date(snapshot.at);
  if (!Number.isFinite(now.getTime())) throw new Error('snapshot has no valid time');
  const table = allowances(plan);
  const findings: Finding[] = [];

  for (const [key, a] of Object.entries(table) as [AllowanceKey, Allowance][]) {
    if (a.derived) continue;
    let value: number;
    let hourValue = 0;
    if (key === 'ai_neurons') {
      value = valid(snapshot.aiNeuronsToday, key);
      hourValue = valid(snapshot.aiNeuronsHour, `${key} hour`);
    } else {
      const source = a.window === 'day' ? snapshot.day : snapshot.window;
      value = valid(source[key as MeterKey], key);
      hourValue = valid(snapshot.hour[key as MeterKey], `${key} hour`);
    }
    const fraction = value / a.limit;
    let level = levelOf(fraction, t, a.billable);
    let projectedFraction: number | undefined;
    if (a.window === 'day' && snapshot.hourSpan > 0) {
      const rate = hourValue / snapshot.hourSpan;
      projectedFraction = (value + rate * hoursLeftToday(now)) / a.limit;
      // A projection can raise a quiet meter to a warning, never to critical or enforce:
      // it is an estimate, and acting on estimates is how the old guard went wrong.
      if (projectedFraction >= 1 && rank(level) < rank('warning')) level = 'warning';
    }
    findings.push({ key, label: a.label, window: a.window, billable: a.billable, value, limit: a.limit, fraction, projectedFraction, level });
  }

  const billableKeys = new Set(Object.entries(table).filter(([, a]) => a.billable).map(([k]) => k));
  const overage = overageUsd(snapshot, (k) => billableKeys.has(k), plan === 'paid');
  if (!Number.isFinite(overage)) throw new Error('estimated overage is not a number');
  const overageFraction = overage / t.overageUsd;
  findings.push({
    key: 'overage_usd',
    label: 'Estimated charge above the plan (USD)',
    window: 'money',
    billable: true,
    value: overage,
    limit: t.overageUsd,
    fraction: overageFraction,
    // Any estimated charge is worth a warning; reaching the limit makes enforcement eligible.
    level: overage >= t.overageUsd ? 'enforce' : overage > 0 ? 'warning' : 'ok',
  });

  let level: Level = 'ok';
  for (const f of findings) if (rank(f.level) > rank(level)) level = f.level;
  const enforceReasons = findings
    .filter((f) => f.level === 'enforce')
    .map((f) => `${f.label}: ${pct(f.fraction)} of ${f.window === 'money' ? 'the limit' : 'the free amount'}`);
  return { at: snapshot.at, plan, findings, overageUsd: overage, level, enforceReasons };
}

export const pct = (fraction: number) => `${(fraction * 100).toFixed(1)}%`;

// ---------------------------------------------------------------------------------------------
// Alert deduplication

export interface AlertMemory {
  /** Highest level the owner was told about for this meter, and when. */
  notifiedLevel: Level;
  notifiedAt: string;
}

export interface AlertPlan {
  /** New or higher levels, and repeats after the cooldown. */
  raised: Finding[];
  /** Meters that had been reported and are now back below the info level. */
  recovered: string[];
  /** Memory to store after the email went out. */
  next: Record<string, AlertMemory>;
}

/** Same level is repeated at most once per this long while it lasts. */
export const ALERT_COOLDOWN_MS = 24 * 3_600_000;

/**
 * Decides which findings to email. Escalations go out at once, repeats wait for the cooldown,
 * and a meter that falls back below `info` after being reported gets one recovery line.
 * A daily quota that resets at 00:00 UTC therefore produces a recovery notice the next run.
 */
export function planAlerts(assessment: Assessment, memory: Record<string, AlertMemory>, now: Date): AlertPlan {
  const raised: Finding[] = [];
  const recovered: string[] = [];
  const next: Record<string, AlertMemory> = {};
  for (const f of assessment.findings) {
    const prev = memory[f.key];
    if (rank(f.level) < rank('info')) {
      if (prev) recovered.push(f.label);
      continue;
    }
    const due = !prev || rank(f.level) > rank(prev.notifiedLevel) || now.getTime() - Date.parse(prev.notifiedAt) >= ALERT_COOLDOWN_MS;
    if (due) {
      raised.push(f);
      next[f.key] = { notifiedLevel: f.level, notifiedAt: now.toISOString() };
    } else {
      // Keep the higher remembered level while it lasts, so a dip and return is not re-sent.
      next[f.key] = prev;
    }
  }
  // Meters no longer in the table (plan changed) are dropped silently.
  return { raised, recovered, next };
}
