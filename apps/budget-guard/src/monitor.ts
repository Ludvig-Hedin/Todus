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

/** A reported meter counts as recovered only below this share, so it cannot flap. */
export const RECOVER_BELOW = 0.4;

/**
 * Lowest level that is emailed. Owner decision 2026-11-28: no email when nothing is wrong, so
 * `info` (half an allowance used) is only visible in the state and logs, never in the inbox.
 */
export const EMAIL_FROM: Level = 'warning';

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
  /** Highest level the owner was told about for this meter, and when. */
  notifiedLevel: Level;
  notifiedAt: string;
  /** Set when the alert came from the projection only; such alerts get no recovery notice. */
  projectedOnly?: boolean;
}

export interface AlertPlan {
  /** New or higher levels, and repeats after the cooldown. */
  raised: Finding[];
  /** Meters that had been reported and are now back below RECOVER_BELOW. Never emailed on their own. */
  recovered: string[];
  /** Memory to store after the email went out. */
  next: Record<string, AlertMemory>;
}

/** Same level is repeated at most once per this long while it lasts. */
export const ALERT_COOLDOWN_MS = 24 * 3_600_000;

/**
 * Decides which findings to email. Only `EMAIL_FROM` and above are emailed. Escalations go out at
 * once, repeats wait for the cooldown. A reported meter that falls back below RECOVER_BELOW is
 * listed in `recovered`; that line rides along with the next real alert, never in its own email.
 */
export function planAlerts(assessment: Assessment, memory: Record<string, AlertMemory>, now: Date): AlertPlan {
  const raised: Finding[] = [];
  const recovered: string[] = [];
  const next: Record<string, AlertMemory> = {};
  for (const f of assessment.findings) {
    const prev = memory[f.key];
    if (rank(f.level) < rank(EMAIL_FROM)) {
      if (!prev) continue;
      // Between RECOVER_BELOW and EMAIL_FROM: keep the memory, say nothing.
      if (f.fraction >= RECOVER_BELOW && !prev.projectedOnly) {
        next[f.key] = prev;
        continue;
      }
      // A projection-only warning that went quiet ends silently after its cooldown.
      if (prev.projectedOnly) {
        if (now.getTime() - Date.parse(prev.notifiedAt) < ALERT_COOLDOWN_MS) next[f.key] = prev;
        continue;
      }
      recovered.push(f.label);
      continue;
    }
    const due = !prev || rank(f.level) > rank(prev.notifiedLevel) || now.getTime() - Date.parse(prev.notifiedAt) >= ALERT_COOLDOWN_MS;
    if (due) {
      raised.push(f);
      next[f.key] = { notifiedLevel: f.level, notifiedAt: now.toISOString(), projectedOnly: f.projectedOnly || undefined };
    } else {
      // Keep the higher remembered level while it lasts, so a dip and return is not re-sent.
      next[f.key] = prev;
    }
  }
  // Meters no longer in the table (plan changed) are dropped silently.
  return { raised, recovered, next };
}
