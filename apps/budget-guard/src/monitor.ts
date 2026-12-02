// Monitoring: turns a usage snapshot into findings and decides which alerts to send.
// Pure functions, no I/O. Nothing here can change anything on the Cloudflare account.

import type { MeterKey, Snapshot } from './meters';
import { allowances, type Allowance, type AllowanceKey, type Plan } from './plan';

/** Ordered from quiet to loud. Dollar stages and enforcement live in firewall.ts. */
export const LEVELS = ['ok', 'info', 'warning', 'critical'] as const;
export type Level = (typeof LEVELS)[number];
export const rank = (level: Level) => LEVELS.indexOf(level);

export interface Thresholds {
  info: number;
  warning: number;
  critical: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { info: 0.5, warning: 0.75, critical: 0.9 };

/**
 * Usage emails go out once at each of these shares of an included amount, and never past the
 * last one (owner decision 2026-12-02: "email at 60%, 70%, 80%, 90% and 100%, then stop at 100%,
 * hard stop"). No "back to normal" emails, no repeats of a step already sent.
 */
export const EMAIL_STEPS = [0.6, 0.7, 0.8, 0.9, 1] as const;

/** A meter's email steps start over only after it falls below this share, so it cannot flap. */
export const RESET_BELOW = 0.4;

/** Highest email step at or below `fraction`, or 0 when under the first one. */
export const stepOf = (fraction: number) => EMAIL_STEPS.reduce<number>((s, x) => (fraction >= x ? x : s), 0);

/** The step after `step`, or undefined after the last one. */
export const nextStep = (step: number): number | undefined => EMAIL_STEPS.find((x) => x > step);

export interface Finding {
  key: AllowanceKey;
  label: string;
  window: Allowance['window'];
  billable: boolean;
  value: number;
  limit: number;
  fraction: number;
  /** Daily meters only: where today ends at the current hourly rate. */
  projectedFraction?: number;
  level: Level;
  /** True when only the end-of-day projection raised the level. */
  projectedOnly?: boolean;
}

export interface Assessment {
  at: string;
  plan: Plan;
  findings: Finding[];
  /** Highest level over all findings. */
  level: Level;
}

function levelOf(fraction: number, t: Thresholds): Level {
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
    let level = levelOf(fraction, t);
    let projectedFraction: number | undefined;
    let projectedOnly = false;
    if (a.window === 'day' && snapshot.hourSpan > 0) {
      const rate = hourValue / snapshot.hourSpan;
      projectedFraction = (value + rate * hoursLeftToday(now)) / a.limit;
      // A projection can raise a quiet meter to a warning, never to critical or enforce:
      // it is an estimate, and acting on estimates is how the old guard went wrong.
      if (projectedFraction >= 1 && rank(level) < rank('warning')) {
        level = 'warning';
        projectedOnly = true;
      }
    }
    findings.push({ key, label: a.label, window: a.window, billable: a.billable, value, limit: a.limit, fraction, projectedFraction, level, projectedOnly });
  }

  let level: Level = 'ok';
  for (const f of findings) if (rank(f.level) > rank(level)) level = f.level;
  return { at: snapshot.at, plan, findings, level };
}

export const pct = (fraction: number) => `${(fraction * 100).toFixed(1)}%`;

// ---------------------------------------------------------------------------------------------
// Alert deduplication

export interface AlertMemory {
  /** Highest email step sent for this meter (0.6 to 1), and when. */
  notifiedStep?: number;
  notifiedAt: string;
  /** Older state, before email steps (2026-12-02). Read once and replaced. */
  notifiedLevel?: Level;
}

export interface StepFinding extends Finding {
  /** The email step this finding crossed. */
  step: number;
}

export interface AlertPlan {
  /** Meters that crossed a new email step. */
  raised: StepFinding[];
  /** Memory to store after the email went out. */
  next: Record<string, AlertMemory>;
}

/** Step already emailed. Old state maps warning to 70% and critical to 90%, so nothing repeats. */
function sentStep(m: AlertMemory | undefined): number {
  if (!m) return 0;
  if (typeof m.notifiedStep === 'number') return m.notifiedStep;
  return m.notifiedLevel === 'critical' ? 0.9 : m.notifiedLevel === 'warning' ? 0.7 : 0;
}

/**
 * Decides which meters to email: only one that crossed a higher step than any sent before. At
 * 100% it gets its last email; nothing more until it falls below RESET_BELOW (a new day or billing
 * period, or freed storage). Going down is never emailed. Projections never trigger an email.
 */
export function planAlerts(assessment: Assessment, memory: Record<string, AlertMemory>, now: Date): AlertPlan {
  const raised: StepFinding[] = [];
  const next: Record<string, AlertMemory> = {};
  for (const f of assessment.findings) {
    const prev = memory[f.key];
    const sent = sentStep(prev);
    const step = stepOf(f.fraction);
    if (step > sent) {
      raised.push({ ...f, step });
      next[f.key] = { notifiedStep: step, notifiedAt: now.toISOString() };
    } else if (prev && sent > 0 && f.fraction >= RESET_BELOW) {
      next[f.key] = { notifiedStep: sent, notifiedAt: prev.notifiedAt };
    }
    // Otherwise the meter is quiet or reset: forget it silently.
  }
  // Meters no longer in the table (plan changed) are dropped silently.
  return { raised, next };
}
