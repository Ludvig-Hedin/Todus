// Cloudflare budget guard and cost firewall. See README.md.
//
// Owner decisions, 2026-10-24:
//  - Monitoring and monitoring-health alerts are separate from usage-triggered enforcement.
//    A failure to read usage never causes a cut. Missing data is never zero.
//  - Target: at most $25 a billing month in total (Workers Paid $5 included). Enforcement cuts
//    the Workers that drive the cost first, then cuts by priority as the estimated total passes
//    $15, $18, $20, $22 and $25 (firewall.ts). Restore needs the owner (scripts/restore.ts).
//  - Enforcement only acts when ENFORCEMENT is "on"; the code swap also needs ENFORCEMENT_STUB.

import { BudgetSpent, CloudflareApi, DEFAULT_REQUEST_BUDGET, killAll, mergeSaved, type CutLevel, type SavedState } from './actions';
import {
  decide,
  DEFAULT_FIREWALL,
  DEFAULT_SERVICE_BUDGETS,
  periodStart,
  STAGES,
  type Approval,
  type Decision,
  type FirewallConfig,
  type StageIndex,
  type Trackers,
} from './firewall';
import { buildInventory, INVENTORY_MAX_AGE_MS, inventoryFindings, needsEarlyRebuild, unknownScripts, withCurrentPolicy, type Inventory } from './inventory';
import { assess, DEFAULT_THRESHOLDS, pct, planAlerts, rank, type AlertMemory, type Assessment, type Level, type Thresholds } from './monitor';
import { parsePlan } from './plan';
import { parseList, policyFor, UNCLASSIFIED_PRIORITY } from './policy';
import { readAll, type ReadOptions } from './usage';

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}

/** Cloudflare Email Routing `send_email` binding. Optional so tests can run without it. */
interface SendEmail {
  send(message: unknown): Promise<void>;
}

export interface Env {
  STATE: KV;
  CF_API_TOKEN: string;
  ACCOUNT_ID: string;
  /** "paid" or "free". */
  PLAN?: string;
  /** Fixed monthly fees in USD. Default 5 on Paid, 0 on Free. */
  FIXED_MONTHLY_USD?: string;
  /** Day of the month the Cloudflare billing period starts. */
  BILLING_ANCHOR_DAY?: string;
  /** JSON object of per-service overage budgets in USD, merged over the defaults. */
  SERVICE_BUDGETS?: string;
  /** Enforcement acts only when this is exactly "on". */
  ENFORCEMENT?: string;
  /** The code swap (last resort) needs this to be exactly "on" too. */
  ENFORCEMENT_STUB?: string;
  /** Test deployments only: enforcement may touch these Workers and nothing else. */
  SCOPE_ONLY?: string;
  /** Test deployments only: honours overrides.forceStage. */
  ALLOW_TEST_OVERRIDES?: string;
  REQUEST_BUDGET?: string;
  ALERT?: SendEmail;
  ALERT_FROM?: string;
  ALERT_TO?: string;
}

export const STATE_KEY = 'monitor/state';
export const INVENTORY_KEY = 'inventory';
export const ENFORCEMENT_KEY = 'enforcement/state';
export const APPROVAL_KEY = 'enforcement/approval';
export const SAVED_KEY = 'enforcement/saved';
export const SAVED_HISTORY_PREFIX = 'enforcement/saved-history/';
export const LOCK_KEY = 'enforcement/lock';
export const OVERRIDES_KEY = 'overrides';
const TEST_ALERT_KEY = 'test-alert-sent';

export const DEGRADED_ALERT_AFTER_MS = 30 * 60_000;
export const MAX_BACKOFF_MS = 60 * 60_000;
/** The cron interval. Only sizes backoff steps; all other timing uses real timestamps. */
export const CRON_INTERVAL_MS = 5 * 60_000;
/** State is rewritten at least this often; the external watchdog treats an older one as a dead guard. */
export const HEARTBEAT_MS = 30 * 60_000;
const LOCK_TTL_MS = 10 * 60_000;
const FINDINGS_ALERT_COOLDOWN_MS = 24 * 3_600_000;

export interface MonitorState {
  v: 3;
  status: 'ok' | 'degraded' | 'unknown';
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  consecutiveFailures: number;
  failingSince?: string;
  lastError?: string;
  backoffUntil?: string;
  degradedNotifiedAt?: string;
  /** Last valid reading, kept through failures for diagnostics. */
  lastReading?: {
    at: string;
    periodStart: string;
    totalUsd: number;
    nextHourUsd: number;
    periodEndUsd: number;
    usdPerHour: number;
    byService: Record<string, number>;
    stage: StageIndex;
    actingStage: StageIndex;
    level: Level;
    top: Array<{ label: string; fraction: number; level: Level }>;
  };
  alerts: Record<string, AlertMemory>;
  /** Highest stage announced per billing period, and highest confirmed (acting) stage announced. */
  stageNotified?: { periodStart: string; stage: StageIndex; acting?: StageIndex };
  /** Other deduplicated notices (anomalies, inventory problems), keyed, with their send time. */
  notices: Record<string, string>;
  trackers: Trackers;
  lastNotification?: { at: string; subject: string; ok: boolean; error?: string };
  recoveredFromCorruptState?: string;
  writtenAt?: string;
}

export interface EnforcementState {
  /** What enforcement has cut and not yet restored, per Worker. */
  cuts: Record<string, { level: CutLevel; at: string; reasons: string[] }>;
  lastRunAt?: string;
  lastActions?: string[];
  lastErrors?: string[];
}

export const freshState = (): MonitorState => ({
  v: 3,
  status: 'unknown',
  consecutiveFailures: 0,
  alerts: {},
  notices: {},
  trackers: {},
});

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ budgetGuard: event, ...data }));

/** `readable` is false when KV itself failed; then the run must not write state back. */
export async function loadState(kv: KV, now: Date): Promise<{ state: MonitorState; readable: boolean }> {
  let raw: string | null;
  try {
    raw = await kv.get(STATE_KEY);
  } catch (error) {
    log('state-unreadable', { error: (error as Error).message });
    return { state: freshState(), readable: false };
  }
  if (!raw) return { state: freshState(), readable: true };
  try {
    const parsed = JSON.parse(raw);
    // State from the previous (v2, monitor-only) guard: start fresh but keep its alert memory.
    if (parsed && parsed.v === 2) return { state: { ...freshState(), alerts: parsed.alerts ?? {} }, readable: true };
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 3) throw new Error('unexpected shape');
    const s = { ...freshState(), ...parsed } as MonitorState;
    s.alerts = s.alerts && typeof s.alerts === 'object' ? s.alerts : {};
    s.notices = s.notices && typeof s.notices === 'object' ? s.notices : {};
    s.trackers = s.trackers && typeof s.trackers === 'object' ? s.trackers : {};
    s.consecutiveFailures = Number.isFinite(s.consecutiveFailures) ? s.consecutiveFailures : 0;
    return { state: s, readable: true };
  } catch {
    log('state-corrupt', {});
    return { state: { ...freshState(), recoveredFromCorruptState: now.toISOString() }, readable: true };
  }
}

async function readJson<T>(kv: KV, key: string): Promise<{ value: T | null; ok: boolean }> {
  try {
    const raw = await kv.get(key);
    if (!raw) return { value: null, ok: true };
    return { value: JSON.parse(raw) as T, ok: true };
  } catch {
    return { value: null, ok: false };
  }
}

export interface Overrides {
  thresholds: Thresholds;
  testAlert: string | null;
  /** Test deployments only (ALLOW_TEST_OVERRIDES): pretend the estimate is this many USD. */
  forceUsd?: number;
}

/** Overrides can only make alert thresholds stricter. They can never cause a cut in production. */
export async function loadOverrides(kv: KV, env: Env): Promise<Overrides> {
  const thresholds = { ...DEFAULT_THRESHOLDS };
  const raw = await kv.get(OVERRIDES_KEY).catch(() => null);
  if (!raw) return { thresholds, testAlert: null };
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw);
    if (!o || typeof o !== 'object') throw new Error('not an object');
  } catch {
    log('overrides-invalid', {});
    return { thresholds, testAlert: null };
  }
  for (const key of Object.keys(thresholds) as (keyof Thresholds)[]) {
    const v = Number(o[key]);
    if (Number.isFinite(v) && v > 0 && v < thresholds[key]) thresholds[key] = v;
  }
  // Fake bills only on a scoped test deployment, never where enforcement could reach everything.
  const testing = env.ALLOW_TEST_OVERRIDES === 'on' && parseList(env.SCOPE_ONLY).length > 0;
  const forceUsd = testing && Number.isFinite(Number(o.forceUsd)) ? Number(o.forceUsd) : undefined;
  return { thresholds, testAlert: o.testAlert === true ? raw : null, forceUsd };
}

export function firewallConfig(env: Env): FirewallConfig {
  const plan = parsePlan(env.PLAN);
  let budgets = { ...DEFAULT_SERVICE_BUDGETS };
  if (env.SERVICE_BUDGETS) {
    try {
      const o = JSON.parse(env.SERVICE_BUDGETS);
      for (const [k, v] of Object.entries(o)) if (Number.isFinite(Number(v)) && Number(v) >= 0) budgets = { ...budgets, [k]: Number(v) };
    } catch {
      log('service-budgets-invalid', {});
    }
  }
  const fixed = Number(env.FIXED_MONTHLY_USD);
  const anchor = Number(env.BILLING_ANCHOR_DAY);
  return {
    ...DEFAULT_FIREWALL,
    plan,
    fixedUsd: Number.isFinite(fixed) && fixed >= 0 ? fixed : plan === 'paid' ? 5 : 0,
    billingAnchorDay: Number.isInteger(anchor) && anchor >= 1 && anchor <= 31 ? anchor : DEFAULT_FIREWALL.billingAnchorDay,
    serviceBudgets: budgets,
  };
}

/** Sends one email. Never throws; the outcome is kept in state. */
async function sendAlert(env: Env, state: MonitorState, subject: string, lines: string[], now: Date): Promise<boolean> {
  if (!env.ALERT || !env.ALERT_FROM || !env.ALERT_TO) {
    log('notification-skipped', { subject, reason: 'no email binding' });
    return false;
  }
  let error: string | undefined;
  try {
    const { EmailMessage } = await import('cloudflare:email' as string);
    // Test deployments are scoped to a canary; say so, so a test never reads as a real emergency.
    const tag = env.SCOPE_ONLY ? '[TEST, canary only] ' : '';
    const raw = [
      `From: Budget guard <${env.ALERT_FROM}>`,
      `To: ${env.ALERT_TO}`,
      `Subject: ${tag}${subject}`,
      `Message-ID: <${crypto.randomUUID()}@${env.ALERT_FROM.split('@')[1]}>`,
      `Date: ${now.toUTCString()}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      ...lines,
    ].join('\r\n');
    await env.ALERT.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, raw));
  } catch (e) {
    error = (e as Error).message;
  }
  state.lastNotification = { at: now.toISOString(), subject, ok: !error, error };
  log('notification', { subject, ok: !error, error });
  return !error;
}

const budget = (env: Env) => Number(env.REQUEST_BUDGET) || DEFAULT_REQUEST_BUDGET;
const usd = (n: number) => `$${n.toFixed(2)}`;

export interface RunOptions {
  read?: ReadOptions;
}

/** Fields that change every run and alone are not worth a KV write. */
const volatile = (s: MonitorState) =>
  JSON.stringify({
    ...s,
    lastAttemptAt: undefined,
    lastSuccessAt: undefined,
    lastReading: undefined,
    writtenAt: undefined,
    // The confirmation clocks (stageSince, offenderSince) must persist; only the reading time
    // and its raw stage numbers change every run.
    trackers: { ...s.trackers, last: s.trackers.last ? { ...s.trackers.last, at: undefined, stage: undefined, velocityStage: undefined } : undefined },
  });

/**
 * The cached inventory, rebuilt once a day, or early (at most hourly) when usage analytics shows a
 * Worker it does not know yet. `seen` is the script names from this run's analytics, already
 * fetched, so the early check costs no API call.
 */
async function loadInventory(env: Env, fetchFn: typeof fetch, now: Date, seen: string[] = []): Promise<Inventory | null> {
  const stored = (await readJson<Inventory>(env.STATE, INVENTORY_KEY)).value;
  const value = stored && stored.workers && stored.builtAt ? withCurrentPolicy(stored) : null;
  const fresh = value && now.getTime() - Date.parse(value.builtAt) < INVENTORY_MAX_AGE_MS;
  const early = value && fresh && needsEarlyRebuild(value, seen, now);
  if (value && fresh && !early) return value;
  if (early && value) log('inventory-early-rebuild', { unknown: unknownScripts(value, seen) });
  try {
    const inv = await buildInventory(new CloudflareApi(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, budget(env)), now, seen);
    await env.STATE.put(INVENTORY_KEY, JSON.stringify(inv)).catch(() => undefined);
    log('inventory', { workers: Object.keys(inv.workers).length, errors: inv.errors.length, notScripts: inv.notScripts?.length ?? 0 });
    return inv;
  } catch (error) {
    log('inventory-failed', { error: (error as Error).message });
    return value;
  }
}

export async function runCheck(env: Env, fetchFn: typeof fetch, now = new Date(), opts: RunOptions = {}): Promise<MonitorState> {
  const { state, readable } = await loadState(env.STATE, now);
  const before = volatile(state);
  const plan = parsePlan(env.PLAN);
  const cfg = firewallConfig(env);
  const overrides = await loadOverrides(env.STATE, env);

  if (overrides.testAlert && (await env.STATE.get(TEST_ALERT_KEY).catch(() => null)) !== overrides.testAlert) {
    const ok = await sendAlert(env, state, 'Budget guard test alert', ['This is a test. The budget guard can reach you by email.'], now);
    if (ok) await env.STATE.put(TEST_ALERT_KEY, overrides.testAlert).catch(() => undefined);
  }

  state.lastAttemptAt = now.toISOString();
  let read: Awaited<ReturnType<typeof readAll>> | undefined;
  let assessment: Assessment | undefined;
  if (state.backoffUntil && Date.parse(state.backoffUntil) > now.getTime()) {
    log('monitor-backoff', { until: state.backoffUntil, failures: state.consecutiveFailures });
  } else {
    try {
      read = await readAll(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, now, {
        ...opts.read,
        windowStart: plan === 'paid' ? periodStart(now, cfg.billingAnchorDay) : undefined,
      });
      assessment = assess(read.snapshot, plan, overrides.thresholds);
    } catch (error) {
      onFailure(state, (error as Error).message, now);
    }
  }

  if (read && assessment) {
    const wasDegraded = state.status === 'degraded' && state.degradedNotifiedAt;
    state.status = 'ok';
    state.lastSuccessAt = now.toISOString();
    state.consecutiveFailures = 0;
    state.failingSince = undefined;
    state.lastError = undefined;
    state.backoffUntil = undefined;
    if (wasDegraded) {
      await sendAlert(env, state, 'Budget guard: monitoring works again', [`Usage can be read again since ${now.toISOString()}.`, 'Nothing was cut while it could not.'], now);
      state.degradedNotifiedAt = undefined;
    }
    await notifyFindings(env, state, assessment, now);

    const inventory = await loadInventory(env, fetchFn, now, Object.keys(read.attribution.scripts));
    if (inventory) await notifyInventory(env, state, inventory, now);
    const approval = (await readJson<Approval>(env.STATE, APPROVAL_KEY)).value;
    let snapshot = read.snapshot;
    if (overrides.forceUsd !== undefined) {
      // Test deployments only: fake an estimate by adding R2 Class A operations worth that many USD.
      const extra = Math.max(0, overrides.forceUsd - cfg.fixedUsd) / 4.5e-6;
      snapshot = { ...snapshot, window: { ...snapshot.window, r2_class_a: 1_000_000 + extra } };
    }
    const decision = inventory
      ? decide(snapshot, read.attribution, inventory, cfg, state.trackers, approval)
      : null;
    if (decision) {
      state.trackers = decision.trackers;
      state.lastReading = summarize(decision, assessment);
      log('usage-snapshot', state.lastReading);
      for (const o of decision.offenders) log('offender', { ...o });
      for (const a of decision.anomalies) log('anomaly', { ...a });
      await enforce(env, fetchFn, state, decision, now);
    } else {
      log('inventory-missing', { note: 'no inventory, so no stage or offender decisions this run' });
    }
  } else if (state.status === 'degraded' && state.failingSince && !state.degradedNotifiedAt) {
    if (now.getTime() - Date.parse(state.failingSince) >= DEGRADED_ALERT_AFTER_MS) {
      const ok = await sendAlert(
        env,
        state,
        'Budget guard URGENT: cannot read usage',
        [
          `Cloudflare usage has not been readable since ${state.failingSince}.`,
          `Latest error: ${state.lastError}`,
          `Last good reading: ${state.lastReading ? `${state.lastReading.at}, about ${usd(state.lastReading.totalUsd)} this period` : 'none'}`,
          '',
          'Nothing is cut because of this. The CPU limits on each Worker still apply. The guard keeps retrying.',
          'Check https://dash.cloudflare.com/?to=/:account/billing if this lasts.',
        ],
        now,
      );
      if (ok) state.degradedNotifiedAt = now.toISOString();
    }
  }

  const stale = !state.writtenAt || now.getTime() - Date.parse(state.writtenAt) >= HEARTBEAT_MS;
  if (readable && (volatile(state) !== before || stale)) {
    state.writtenAt = now.toISOString();
    await env.STATE.put(STATE_KEY, JSON.stringify(state)).catch((error: Error) => log('state-unsaved', { error: error.message }));
  }
  log('monitor-run', { status: state.status, usd: state.lastReading?.totalUsd, stage: state.lastReading?.stage });
  return state;
}

function summarize(d: Decision, a: Assessment): NonNullable<MonitorState['lastReading']> {
  return {
    at: a.at,
    periodStart: d.estimate.periodStart,
    totalUsd: round(d.estimate.totalUsd),
    nextHourUsd: round(d.estimate.nextHourUsd),
    periodEndUsd: round(d.estimate.periodEndUsd),
    usdPerHour: round(d.estimate.usdPerHour),
    byService: Object.fromEntries(Object.entries(d.estimate.now.byService).map(([k, v]) => [k, round(v ?? 0)])),
    stage: d.stage,
    actingStage: d.actingStage,
    level: a.level,
    top: [...a.findings].sort((x, y) => y.fraction - x.fraction).slice(0, 5).map((f) => ({ label: f.label, fraction: round(f.fraction), level: f.level })),
  };
}
const round = (n: number) => Math.round(n * 10_000) / 10_000;

function onFailure(state: MonitorState, message: string, now: Date) {
  state.status = 'degraded';
  state.consecutiveFailures += 1;
  state.failingSince ??= now.toISOString();
  state.lastError = message.slice(0, 500);
  if (state.consecutiveFailures >= 2) {
    const wait = Math.min(MAX_BACKOFF_MS, CRON_INTERVAL_MS * 2 ** (state.consecutiveFailures - 2));
    state.backoffUntil = new Date(now.getTime() + wait * (1 + Math.random() * 0.1) - 30_000).toISOString();
  }
  log('api-failure', { error: state.lastError, failures: state.consecutiveFailures, failingSince: state.failingSince, backoffUntil: state.backoffUntil });
}

async function notifyFindings(env: Env, state: MonitorState, a: Assessment, now: Date) {
  const p = planAlerts(a, state.alerts, now);
  if (p.raised.length === 0 && p.recovered.length === 0) {
    state.alerts = p.next;
    return;
  }
  const worst = p.raised.reduce<Level>((w, f) => (rank(f.level) > rank(w) ? f.level : w), 'ok');
  const subject = p.raised.length
    ? `Budget guard ${worst.toUpperCase()}: ${p.raised[0].label} at ${pct(p.raised[0].fraction)}`
    : 'Budget guard: usage back to normal';
  const lines = [
    ...p.raised.map(
      (f) =>
        `- [${f.level}] ${f.label}: ${Number(f.value.toPrecision(6))} of ${f.limit} included (${pct(f.fraction)})` +
        (f.projectedFraction !== undefined ? `, about ${pct(f.projectedFraction)} by 00:00 UTC at the current rate` : ''),
    ),
    ...(p.recovered.length ? ['', 'Back to normal:', ...p.recovered.map((r) => `- ${r}`)] : []),
    '',
    'Included amounts used up start costing money on Workers Paid. See the dollar estimate in the next stage email if any.',
  ];
  if (await sendAlert(env, state, subject, lines, now)) state.alerts = p.next;
}

async function notice(env: Env, state: MonitorState, key: string, subject: string, lines: string[], now: Date) {
  const last = state.notices[key];
  if (last && now.getTime() - Date.parse(last) < FINDINGS_ALERT_COOLDOWN_MS) return;
  if (await sendAlert(env, state, subject, lines, now)) state.notices[key] = now.toISOString();
}

async function notifyInventory(env: Env, state: MonitorState, inv: Inventory, now: Date) {
  const f = inventoryFindings(inv);
  if (f.unregistered.length) {
    // Every run, in the Worker log: free, and visible even while the daily email is on cooldown.
    log('unclassified-workers', { workers: f.unregistered, priority: UNCLASSIFIED_PRIORITY });
    await notice(env, state, `unregistered:${f.unregistered.join(',')}`, 'Budget guard: Workers outside the shutdown policy', [
      `New or unknown Workers: ${f.unregistered.join(', ')}.`,
      `They are treated as priority ${UNCLASSIFIED_PRIORITY} (cut first). Classify them in apps/budget-guard/src/policy.ts,`,
      'then check with: bun apps/budget-guard/scripts/check-policy.ts',
    ], now);
  }
}

/** "name (level)", marked when the Worker has no classification and is cut on the default. */
const describeTarget = (worker: string, level: CutLevel) =>
  policyFor(worker).classification === 'unclassified' ? `${worker} (${level}, unclassified: default priority ${UNCLASSIFIED_PRIORITY})` : `${worker} (${level})`;

/** Stores the restore data merged with what is stored, keeps a history copy, and reads it back. */
export async function persistVerified(kv: KV, saved: SavedState, now: Date): Promise<void> {
  const existing = await kv.get(SAVED_KEY);
  let merged = saved;
  let key = SAVED_KEY;
  if (existing) {
    try {
      merged = mergeSaved(JSON.parse(existing), saved);
    } catch {
      key = `${SAVED_KEY}-${now.toISOString()}`;
    }
  }
  const value = JSON.stringify(merged);
  if (existing === value) return;
  await kv.put(key, value);
  if ((await kv.get(key)) !== value) throw new Error('restore data did not read back');
  // Versioned copy, so one damaged key is never the only record.
  await kv.put(`${SAVED_HISTORY_PREFIX}${now.toISOString()}`, value);
}

function decisionLines(d: Decision): string[] {
  const e = d.estimate;
  return [
    `Estimated Cloudflare bill this period (${e.periodStart.slice(0, 10)} to ${e.periodEnd.slice(0, 10)}): ${usd(e.totalUsd)}, including the fixed fee.`,
    `In one hour at the current rate: ${usd(e.nextHourUsd)}. At period end: ${usd(e.periodEndUsd)}. Growth: ${usd(e.usdPerHour)} an hour.`,
    `By service: ${Object.entries(e.now.byService).map(([k, v]) => `${k} ${usd(v ?? 0)}`).join(', ') || 'no usage charges yet'}`,
    'These are estimates from usage analytics, not Cloudflare billing data. Analytics can lag by minutes.',
    ...(d.offenders.length ? ['', 'Driving the cost:', ...d.offenders.map((o) => `- ${o.worker}: ${o.reason}`)] : []),
    ...(d.anomalies.length ? ['', 'Unusual traffic:', ...d.anomalies.map((a) => `- ${a.worker}: ${Math.round(a.requestsPerHour)}/h vs ${Math.round(a.baselinePerHour)}/h usual, ~${usd(a.projectedUsd)} by period end`)] : []),
  ];
}

async function enforce(env: Env, fetchFn: typeof fetch, state: MonitorState, d: Decision, now: Date) {
  const on = env.ENFORCEMENT === 'on';
  const scope = parseList(env.SCOPE_ONLY);
  const targets: Record<string, CutLevel> = {};
  for (const [w, t] of Object.entries(d.targets)) if (scope.length === 0 || scope.includes(w)) targets[w] = t.level;
  const planned = Object.entries(targets).map(([w, l]) => describeTarget(w, l));
  const unclassifiedTargets = Object.keys(targets).filter((w) => policyFor(w).classification === 'unclassified');
  if (unclassifiedTargets.length) log('unclassified-targets', { workers: unclassifiedTargets, stage: STAGES[d.actingStage].name });

  // Stage notices: one per stage per period, sent BEFORE any cut so the owner hears first.
  const samePeriod = state.stageNotified && state.stageNotified.periodStart === d.estimate.periodStart;
  const prevStage = samePeriod ? state.stageNotified!.stage : 0;
  const prevActing = samePeriod ? (state.stageNotified!.acting ?? 0) : 0;
  const topStage = Math.max(d.stage, d.velocityStage) as StageIndex;
  const newOffenders = d.offenders.some((o) => !state.notices[`offender:${d.estimate.periodStart}:${o.worker}`]);
  if (
    topStage > prevStage ||
    (d.actingStage > prevActing && d.actingStage >= 2) ||
    (newOffenders && d.offenders.length) ||
    d.anomalies.some((a) => !state.notices[`anomaly:${now.toISOString().slice(0, 10)}:${a.worker}`])
  ) {
    const name = STAGES[topStage].name;
    const subject =
      topStage >= 4
        ? `Budget guard EMERGENCY: about ${usd(d.estimate.totalUsd)} (${name})`
        : topStage >= 1
          ? `Budget guard WARNING: about ${usd(d.estimate.totalUsd)} this period (${name})`
          : `Budget guard: cost driver found (${d.offenders.map((o) => o.worker).join(', ') || d.anomalies.map((a) => a.worker).join(', ')})`;
    const ok = await sendAlert(env, state, subject, [
      ...decisionLines(d),
      '',
      on ? `Planned cuts this run: ${planned.join(', ') || 'none yet'}` : `Enforcement is OFF. It would cut: ${planned.join(', ') || 'nothing'}.`,
      ...(d.pending.length ? [`Waiting for a second reading: ${d.pending.join('; ')}`] : []),
      ...(env.ENFORCEMENT_STUB === 'on' ? [] : Object.values(targets).includes('stub') ? ['Code swap (needed to stop Durable Object alarms) is not approved; those Workers only lose their traffic.'] : []),
    ], now);
    if (ok) {
      state.stageNotified = { periodStart: d.estimate.periodStart, stage: Math.max(topStage, prevStage) as StageIndex, acting: Math.max(d.actingStage, prevActing) as StageIndex };
      for (const o of d.offenders) state.notices[`offender:${d.estimate.periodStart}:${o.worker}`] = now.toISOString();
      for (const a of d.anomalies) state.notices[`anomaly:${now.toISOString().slice(0, 10)}:${a.worker}`] = now.toISOString();
    }
  }

  if (Object.keys(targets).length === 0) return;
  if (!on) return log('enforcement-decision', { act: false, why: 'enforcement is off', targets });
  // Fail closed: a deployment with test switches must be scoped, or it acts on nothing.
  if (env.ALLOW_TEST_OVERRIDES === 'on' && scope.length === 0) return log('enforcement-decision', { act: false, why: 'test deployment without SCOPE_ONLY' });

  const enfRead = await readJson<EnforcementState>(env.STATE, ENFORCEMENT_KEY);
  if (!enfRead.ok) return log('enforcement-decision', { act: false, why: 'enforcement state unreadable' });
  const enf: EnforcementState = enfRead.value ?? { cuts: {} };

  // Best-effort lock: KV has no compare-and-set, so write a run id and read it back.
  const runId = crypto.randomUUID();
  try {
    const held = await env.STATE.get(LOCK_KEY);
    if (held) {
      const h = JSON.parse(held);
      if (now.getTime() - Date.parse(h.at) < LOCK_TTL_MS && h.runId !== runId) return log('enforcement-decision', { act: false, why: 'lock held' });
    }
    await env.STATE.put(LOCK_KEY, JSON.stringify({ runId, at: now.toISOString() }), { expirationTtl: 600 });
    if (JSON.parse((await env.STATE.get(LOCK_KEY)) ?? '{}').runId !== runId) return log('enforcement-decision', { act: false, why: 'lost lock' });
  } catch (error) {
    return log('enforcement-decision', { act: false, why: `lock unavailable: ${(error as Error).message}` });
  }

  log('enforcement-decision', { act: true, targets, stage: STAGES[d.actingStage].name });
  const api = new CloudflareApi(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, budget(env));
  let result: { actions: string[]; errors: string[]; aborted: boolean; saved?: SavedState };
  try {
    result = await killAll(api, (saved) => persistVerified(env.STATE, saved, now), targets, {
      offset: Math.floor(now.getTime() / CRON_INTERVAL_MS),
      stubAllowed: env.ENFORCEMENT_STUB === 'on',
    });
  } catch (error) {
    if (error instanceof BudgetSpent) return releaseLock(env.STATE, runId);
    result = { actions: [], errors: [`enforcement failed: ${(error as Error).message}`], aborted: true };
  }
  await releaseLock(env.STATE, runId);
  for (const a of result.actions) log('enforcement-action', { action: a, ok: true });
  for (const e of result.errors) log('enforcement-action', { error: e, ok: false });

  const changed = result.actions.length > 0 || JSON.stringify(result.errors) !== JSON.stringify(enf.lastErrors ?? []);
  for (const [w, level] of Object.entries(targets)) {
    if (result.aborted) break;
    const prev = enf.cuts[w];
    if (!prev || prev.level !== level) enf.cuts[w] = { level, at: now.toISOString(), reasons: d.targets[w].reasons };
  }
  if (changed) {
    enf.lastRunAt = now.toISOString();
    enf.lastActions = result.actions;
    enf.lastErrors = result.errors;
    await env.STATE.put(ENFORCEMENT_KEY, JSON.stringify(enf)).catch(() => undefined);
    const restoreRecord = await env.STATE.get(SAVED_KEY).catch(() => null);
    await sendAlert(
      env,
      state,
      result.errors.length ? 'Budget guard: cuts made, some failed' : `Budget guard cut ${Object.keys(targets).length} Worker(s)`,
      [
        ...decisionLines(d),
        '',
        `Done this run: ${result.actions.join(', ') || 'nothing new'}`,
        ...(result.errors.length ? ['', 'Errors:', ...result.errors.map((e) => `- ${e}`)] : []),
        ...(result.aborted ? ['', 'Stopped early: restore data could not be stored, so nothing more was cut.'] : []),
        ...(unclassifiedTargets.length
          ? ['', `Not in the shutdown policy, so cut on the default priority ${UNCLASSIFIED_PRIORITY}: ${unclassifiedTargets.join(', ')}. Classify them in apps/budget-guard/src/policy.ts.`]
          : []),
        '',
        'Still running: the guard itself and every Worker not listed above.',
        'Nothing is restored automatically, not even at the next billing period. Restore: bun apps/budget-guard/scripts/restore.ts',
        '',
        'Restore record (backup copy):',
        (restoreRecord ?? '(none)').slice(0, 20_000),
      ],
      now,
    );
  }
}

/** Releases the lock if it is still ours. The TTL only covers a run that crashed. */
async function releaseLock(kv: KV, runId: string) {
  try {
    const held = JSON.parse((await kv.get(LOCK_KEY)) ?? '{}');
    if (held.runId === runId) await kv.delete?.(LOCK_KEY);
  } catch {
    /* expires on its own */
  }
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runCheck(env, fetch));
  },
};
