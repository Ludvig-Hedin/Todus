// Cloudflare budget guard. See README.md.
//
// Two separate phases, owner decision 2026-10-24:
//  1. Monitoring (every run): read usage, validate it, assess it against the plan's allowances,
//     log, and email deduplicated alerts. It never changes anything on the account. When usage
//     cannot be read it marks itself degraded, backs off and warns. A monitoring failure is never
//     a reason to switch anything off.
//  2. Enforcement (only when ENFORCEMENT is "on"): runs only after a confirmed, freshly read,
//     usage-based trigger on a meter that can actually bill, and only against Workers on the
//     explicit allowlist that are not protected (policy.ts). Restore data is stored and verified
//     before every cut. Replacing code with the stub needs ENFORCEMENT_STUB "on" as well.

import { BudgetSpent, CloudflareApi, DEFAULT_REQUEST_BUDGET, killAll, mergeSaved, type SavedState } from './actions';
import { assess, DEFAULT_THRESHOLDS, pct, planAlerts, rank, type AlertMemory, type Assessment, type Level, type Thresholds } from './monitor';
import { parsePlan } from './plan';
import { parseList, resolveTargets } from './policy';
import { readSnapshot, type ReadOptions } from './usage';

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** Cloudflare Email Routing `send_email` binding (free). Optional so tests can run without it. */
interface SendEmail {
  send(message: unknown): Promise<void>;
}

export interface Env {
  STATE: KV;
  CF_API_TOKEN: string;
  ACCOUNT_ID: string;
  /** "free" (default) or "paid". Decides which allowances apply. */
  PLAN?: string;
  /** Enforcement runs only when this is exactly "on". */
  ENFORCEMENT?: string;
  /** Comma-separated Workers enforcement may cut. Empty by default. Protected names are refused. */
  ENFORCEMENT_ALLOWLIST?: string;
  /** Comma-separated extra names to protect on top of policy.ts. */
  PROTECTED_EXTRA?: string;
  /** Replacing code with the stub. Exactly "on" to allow; separate approval from ENFORCEMENT. */
  ENFORCEMENT_STUB?: string;
  /** Outgoing requests one run may make. Default fits Workers Free (50); raise on Paid. */
  REQUEST_BUDGET?: string;
  ALERT?: SendEmail;
  ALERT_FROM?: string;
  ALERT_TO?: string;
}

export const STATE_KEY = 'monitor/state';
export const SAVED_KEY = 'enforcement/saved';
export const LOCK_KEY = 'enforcement/lock';
export const OVERRIDES_KEY = 'overrides';
const TEST_ALERT_KEY = 'test-alert-sent';

/** Degraded monitoring is reported once it has lasted this long. */
export const DEGRADED_ALERT_AFTER_MS = 60 * 60_000;
/** A usage trigger must be seen again at least this much later before enforcement acts. */
export const CONFIRM_TRIGGER_MS = 10 * 60_000;
/** Snapshots older than this are never acted on. */
export const MAX_SNAPSHOT_AGE_MS = 30 * 60_000;
/** Longest pause between attempts while usage cannot be read. */
export const MAX_BACKOFF_MS = 2 * 3_600_000;
/** The cron interval. Only used to size backoff steps; elapsed time always comes from timestamps. */
export const CRON_INTERVAL_MS = 15 * 60_000;
/** State is rewritten at least this often, so the summary shows a recent successful check. */
const HEARTBEAT_MS = 60 * 60_000;
const LOCK_TTL_MS = 10 * 60_000;

export interface SnapshotSummary {
  at: string;
  level: Level;
  overageUsd: number;
  /** The busiest meters, highest share first. */
  top: Array<{ key: string; label: string; value: number; limit: number; fraction: number; projectedFraction?: number; level: Level }>;
}

export interface EnforcementState {
  /** True once enforcement has cut something. Stays true until scripts/restore.ts clears it. */
  active: boolean;
  since?: string;
  reasons?: string[];
  lastRunAt?: string;
  lastActions?: string[];
  lastErrors?: string[];
  /** Allowlisted but protected names, never touched. */
  refused?: string[];
}

export interface MonitorState {
  v: 2;
  status: 'ok' | 'degraded' | 'unknown';
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  consecutiveFailures: number;
  failingSince?: string;
  lastError?: string;
  backoffUntil?: string;
  degradedNotifiedAt?: string;
  /** Last valid snapshot, kept through failures for diagnostics. */
  lastSnapshot?: SnapshotSummary;
  alerts: Record<string, AlertMemory>;
  /** A usage trigger waiting for confirmation by a later read. */
  trigger?: { firstAt: string; reasons: string[] };
  enforcement: EnforcementState;
  lastNotification?: { at: string; subject: string; ok: boolean; error?: string };
  /** Set when stored state could not be parsed and monitoring started over. */
  recoveredFromCorruptState?: string;
  writtenAt?: string;
}

export const freshState = (): MonitorState => ({
  v: 2,
  status: 'unknown',
  consecutiveFailures: 0,
  alerts: {},
  enforcement: { active: false },
});

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ budgetGuard: event, ...data }));

export async function loadState(kv: KV, now: Date): Promise<MonitorState> {
  let raw: string | null;
  try {
    raw = await kv.get(STATE_KEY);
  } catch (error) {
    log('state-unreadable', { error: (error as Error).message });
    return freshState();
  }
  if (!raw) return freshState();
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 2) throw new Error('unexpected shape');
    const s = { ...freshState(), ...parsed } as MonitorState;
    s.alerts = s.alerts && typeof s.alerts === 'object' ? s.alerts : {};
    s.enforcement = s.enforcement && typeof s.enforcement === 'object' ? s.enforcement : { active: false };
    s.consecutiveFailures = Number.isFinite(s.consecutiveFailures) ? s.consecutiveFailures : 0;
    return s;
  } catch {
    // Corrupt state is a monitoring problem, not a usage signal. Start over and say so.
    log('state-corrupt', {});
    return { ...freshState(), recoveredFromCorruptState: now.toISOString() };
  }
}

/** Overrides can only make alerting stricter, and `forceTrip` is only honoured by enforcement. */
export async function loadOverrides(kv: KV): Promise<{ thresholds: Thresholds; forceTrip: boolean; testAlert: string | null }> {
  const thresholds = { ...DEFAULT_THRESHOLDS };
  const raw = await kv.get(OVERRIDES_KEY).catch(() => null);
  if (!raw) return { thresholds, forceTrip: false, testAlert: null };
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw);
    if (!o || typeof o !== 'object') throw new Error('not an object');
  } catch {
    log('overrides-invalid', {});
    return { thresholds, forceTrip: false, testAlert: null };
  }
  for (const key of Object.keys(thresholds) as (keyof Thresholds)[]) {
    const v = Number(o[key]);
    if (Number.isFinite(v) && v > 0 && v < thresholds[key]) thresholds[key] = v;
  }
  return { thresholds, forceTrip: o.forceTrip === true, testAlert: o.testAlert === true ? raw : null };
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
    const raw = [
      `From: Budget guard <${env.ALERT_FROM}>`,
      `To: ${env.ALERT_TO}`,
      `Subject: ${subject}`,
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

function summarize(a: Assessment): SnapshotSummary {
  const top = [...a.findings]
    .sort((x, y) => y.fraction - x.fraction)
    .slice(0, 8)
    .map((f) => ({
      key: f.key,
      label: f.label,
      value: Number(f.value.toPrecision(6)),
      limit: f.limit,
      fraction: Number(f.fraction.toFixed(4)),
      projectedFraction: f.projectedFraction === undefined ? undefined : Number(f.projectedFraction.toFixed(4)),
      level: f.level,
    }));
  return { at: a.at, level: a.level, overageUsd: Number(a.overageUsd.toFixed(4)), top };
}

const budget = (env: Env) => Number(env.REQUEST_BUDGET) || DEFAULT_REQUEST_BUDGET;

export interface RunOptions {
  read?: ReadOptions;
}

/** Fields that change every run and alone are not worth a KV write. */
const volatile = (s: MonitorState) => JSON.stringify({ ...s, lastAttemptAt: undefined, lastSuccessAt: undefined, lastSnapshot: undefined, writtenAt: undefined });

export async function runCheck(env: Env, fetchFn: typeof fetch, now = new Date(), opts: RunOptions = {}): Promise<MonitorState> {
  const state = await loadState(env.STATE, now);
  const before = volatile(state);
  const plan = parsePlan(env.PLAN);
  const { thresholds, forceTrip, testAlert } = await loadOverrides(env.STATE);

  if (testAlert && (await env.STATE.get(TEST_ALERT_KEY).catch(() => null)) !== testAlert) {
    const ok = await sendAlert(env, state, 'Budget guard test alert', ['This is a test. The budget guard can reach you by email.'], now);
    if (ok) await env.STATE.put(TEST_ALERT_KEY, testAlert).catch(() => undefined);
  }

  state.lastAttemptAt = now.toISOString();
  let assessment: Assessment | undefined;

  if (state.backoffUntil && Date.parse(state.backoffUntil) > now.getTime()) {
    log('monitor-backoff', { until: state.backoffUntil, failures: state.consecutiveFailures });
  } else {
    try {
      const snapshot = await readSnapshot(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, now, opts.read);
      assessment = assess(snapshot, plan, thresholds);
    } catch (error) {
      onFailure(state, (error as Error).message, now);
    }
  }

  if (assessment) {
    const wasDegraded = state.status === 'degraded' && state.degradedNotifiedAt;
    state.status = 'ok';
    state.lastSuccessAt = now.toISOString();
    state.consecutiveFailures = 0;
    state.failingSince = undefined;
    state.lastError = undefined;
    state.backoffUntil = undefined;
    state.lastSnapshot = summarize(assessment);
    log('usage-snapshot', { plan, ...state.lastSnapshot });
    for (const f of assessment.findings) {
      if (rank(f.level) >= rank('info')) log('threshold', { key: f.key, level: f.level, fraction: f.fraction, projected: f.projectedFraction });
    }
    if (wasDegraded) {
      await sendAlert(env, state, 'Budget guard: monitoring works again', [`Usage can be read again since ${now.toISOString()}.`, 'Nothing was switched off while it could not.'], now);
      state.degradedNotifiedAt = undefined;
    }
    await notifyUsage(env, state, assessment, now);
    await enforce(env, fetchFn, state, assessment, forceTrip, now);
  } else if (state.status === 'degraded' && state.failingSince && !state.degradedNotifiedAt) {
    if (now.getTime() - Date.parse(state.failingSince) >= DEGRADED_ALERT_AFTER_MS) {
      const ok = await sendAlert(
        env,
        state,
        'Budget guard: cannot read usage',
        [
          `Cloudflare usage has not been readable since ${state.failingSince}.`,
          `Latest error: ${state.lastError}`,
          `Last good check: ${state.lastSuccessAt ?? 'none yet'}`,
          '',
          'Nothing has been switched off. Everything keeps running. The guard keeps retrying.',
        ],
        now,
      );
      if (ok) state.degradedNotifiedAt = now.toISOString();
    }
  }

  const stale = !state.writtenAt || now.getTime() - Date.parse(state.writtenAt) >= HEARTBEAT_MS;
  if (volatile(state) !== before || stale) {
    state.writtenAt = now.toISOString();
    await env.STATE.put(STATE_KEY, JSON.stringify(state)).catch((error: Error) => log('state-unsaved', { error: error.message }));
  }
  log('monitor-run', { status: state.status, level: state.lastSnapshot?.level, enforcement: state.enforcement.active });
  return state;
}

function onFailure(state: MonitorState, message: string, now: Date) {
  state.status = 'degraded';
  state.consecutiveFailures += 1;
  state.failingSince ??= now.toISOString();
  state.lastError = message.slice(0, 500);
  // The first failure retries at the next cron run; after that the wait doubles, capped, with
  // up to 10% jitter so a shared outage does not line every retry up on the same minute.
  if (state.consecutiveFailures >= 2) {
    const wait = Math.min(MAX_BACKOFF_MS, CRON_INTERVAL_MS * 2 ** (state.consecutiveFailures - 2));
    state.backoffUntil = new Date(now.getTime() + wait * (1 + Math.random() * 0.1) - 60_000).toISOString();
  }
  log('api-failure', { error: state.lastError, failures: state.consecutiveFailures, failingSince: state.failingSince, backoffUntil: state.backoffUntil });
}

async function notifyUsage(env: Env, state: MonitorState, a: Assessment, now: Date) {
  const plan = planAlerts(a, state.alerts, now);
  if (plan.raised.length === 0 && plan.recovered.length === 0) return;
  const worst = plan.raised.reduce<Level>((w, f) => (rank(f.level) > rank(w) ? f.level : w), 'ok');
  const subject = plan.raised.length
    ? `Budget guard ${worst === 'enforce' ? 'CRITICAL' : worst.toUpperCase()}: ${plan.raised[0].label} at ${pct(plan.raised[0].fraction)}`
    : 'Budget guard: usage back to normal';
  const lines = [
    `Plan: Workers ${a.plan === 'free' ? 'Free (daily limits only make requests fail; only R2 can bill)' : 'Paid'}`,
    '',
    ...plan.raised.map(
      (f) =>
        `- [${f.level}] ${f.label}: ${Number(f.value.toPrecision(6))} of ${f.limit} (${pct(f.fraction)})` +
        (f.projectedFraction !== undefined ? `, about ${pct(f.projectedFraction)} by 00:00 UTC at the current rate` : '') +
        (f.billable ? '' : ', cannot bill'),
    ),
    ...(plan.recovered.length ? ['', 'Back to normal:', ...plan.recovered.map((r) => `- ${r}`)] : []),
    '',
    `Estimated charge above the plan: $${a.overageUsd.toFixed(2)}`,
    `Enforcement: ${env.ENFORCEMENT === 'on' ? 'on' : 'off, nothing will be switched off'}`,
  ];
  const ok = await sendAlert(env, state, subject, lines, now);
  if (ok) {
    // Remember only what was actually delivered, so a failed email is retried next run.
    state.alerts = plan.next;
  }
}

/** Stores the restore data, merged with what is already stored, and reads it back. */
export async function persistVerified(kv: KV, saved: SavedState, now: Date): Promise<void> {
  const existing = await kv.get(SAVED_KEY);
  let merged = saved;
  let key = SAVED_KEY;
  if (existing) {
    try {
      merged = mergeSaved(JSON.parse(existing), saved);
    } catch {
      // Never overwrite a record we cannot read: write beside it instead.
      key = `${SAVED_KEY}-${now.toISOString()}`;
    }
  }
  const value = JSON.stringify(merged);
  await kv.put(key, value);
  if ((await kv.get(key)) !== value) throw new Error('restore data did not read back');
}

async function enforce(env: Env, fetchFn: typeof fetch, state: MonitorState, a: Assessment, forceTrip: boolean, now: Date) {
  const on = env.ENFORCEMENT === 'on';
  const reasons = [...a.enforceReasons];
  if (forceTrip && on) reasons.push('manual: overrides.forceTrip');

  // Track the trigger whether or not enforcement is on, so turning it on later starts informed.
  if (reasons.length === 0) state.trigger = undefined;
  else state.trigger ??= { firstAt: now.toISOString(), reasons };
  if (state.trigger) state.trigger.reasons = reasons;

  const skip = (why: string) => log('enforcement-decision', { act: false, why, reasons });
  if (!on) return reasons.length ? skip('enforcement is off') : undefined;
  const { eligible, refused } = resolveTargets(parseList(env.ENFORCEMENT_ALLOWLIST), parseList(env.PROTECTED_EXTRA));
  state.enforcement.refused = refused.length ? refused : undefined;
  if (refused.length) log('enforcement-refused', { refused });
  if (!state.enforcement.active) {
    if (reasons.length === 0) return;
    const confirmed = forceTrip || now.getTime() - Date.parse(state.trigger!.firstAt) >= CONFIRM_TRIGGER_MS;
    if (!confirmed) return skip('waiting for a second reading to confirm');
  }
  if (now.getTime() - Date.parse(a.at) > MAX_SNAPSHOT_AGE_MS) return skip('snapshot too old');
  if (eligible.length === 0) return skip('allowlist is empty');

  // Best-effort lock: KV has no compare-and-set, so write a run id and read it back.
  const runId = crypto.randomUUID();
  const held = await env.STATE.get(LOCK_KEY).catch(() => null);
  if (held) {
    try {
      const h = JSON.parse(held);
      if (now.getTime() - Date.parse(h.at) < LOCK_TTL_MS) return skip('another run holds the lock');
    } catch {
      /* unreadable lock: treat as expired */
    }
  }
  try {
    await env.STATE.put(LOCK_KEY, JSON.stringify({ runId, at: now.toISOString() }), { expirationTtl: 600 });
    const mine = JSON.parse((await env.STATE.get(LOCK_KEY)) ?? '{}');
    if (mine.runId !== runId) return skip('lost the lock to another run');
  } catch (error) {
    return skip(`lock unavailable: ${(error as Error).message}`);
  }

  if (!state.enforcement.active) state.enforcement = { active: true, since: now.toISOString(), reasons, refused: state.enforcement.refused };
  log('enforcement-decision', { act: true, reasons, targets: eligible, stub: env.ENFORCEMENT_STUB === 'on' });
  const api = new CloudflareApi(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, budget(env));
  let result;
  try {
    result = await killAll(api, (saved) => persistVerified(env.STATE, saved, now), eligible, {
      offset: Math.floor(now.getTime() / CRON_INTERVAL_MS),
      swap: env.ENFORCEMENT_STUB === 'on',
    });
  } catch (error) {
    if (error instanceof BudgetSpent) return;
    result = { actions: [], errors: [`enforcement failed: ${(error as Error).message}`], unfinished: false, aborted: true };
  }
  const changed =
    result.actions.length > 0 || JSON.stringify(result.errors) !== JSON.stringify(state.enforcement.lastErrors ?? []);
  state.enforcement.lastRunAt = now.toISOString();
  state.enforcement.lastActions = result.actions;
  state.enforcement.lastErrors = result.errors;
  for (const action of result.actions) log('enforcement-action', { action, ok: true });
  for (const error of result.errors) log('enforcement-action', { error, ok: false });
  if (changed) {
    await sendAlert(
      env,
      state,
      result.errors.length ? 'Budget guard: enforcement had errors' : 'Budget guard switched Workers off',
      [
        `Why: ${reasons.join('; ') || (state.enforcement.reasons ?? []).join('; ')}`,
        `Workers in scope: ${eligible.join(', ')}`,
        `Done this run: ${result.actions.join(', ') || 'nothing new'}`,
        ...(result.errors.length ? ['', 'Errors:', ...result.errors.map((e) => `- ${e}`)] : []),
        ...(result.aborted ? ['', 'Stopped early: restore data could not be stored, so nothing more was cut.'] : []),
        '',
        'Protected Workers were not touched. Restore: bun apps/budget-guard/scripts/restore.ts',
      ],
      now,
    );
  }
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runCheck(env, fetch));
  },
};
