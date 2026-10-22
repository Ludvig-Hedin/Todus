// Cloudflare budget guard. Runs on a cron, reads account-wide usage and, before anything on
// the account can cost more than the plan's included amounts, cuts all traffic to every other
// Worker on the account and swaps their code for a stub. It stays tripped until someone runs
// scripts/restore.ts.

import { CloudflareApi, DEFAULT_REQUEST_BUDGET, killAll, mergeSaved, type SavedState } from './actions';
import { decide, DEFAULT_CONFIG, type GuardConfig } from './meters';
import { readSnapshot, UsageReadError } from './usage';

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

/** Cloudflare Email Routing `send_email` binding (free). Optional so tests can run without it. */
interface SendEmail {
  send(message: unknown): Promise<void>;
}

export interface Env {
  STATE: KV;
  CF_API_TOKEN: string;
  ACCOUNT_ID: string;
  /** Test deployments only. Comma-separated scripts the kill is limited to. */
  KILL_ONLY?: string;
  /** Outgoing requests one run may make. Default fits Workers Free (50); raise on Paid. */
  REQUEST_BUDGET?: string;
  ALERT?: SendEmail;
  ALERT_FROM?: string;
  ALERT_TO?: string;
}

export interface GuardState {
  tripped: boolean;
  trippedAt?: string;
  reasons: string[];
  hardFailures: number;
  softFailures: number;
  /**
   * When reads started failing. Trips are decided on elapsed time, not on the counters: a KV
   * read can be a minute stale, which can lose a counter increment but cannot move this back.
   */
  failingSince?: string;
  lastError?: string;
}

/** Outcome of the latest kill run that did or failed something. */
export interface LastKill {
  at: string;
  actions: string[];
  errors: string[];
}

/** Hard errors (bad token, changed schema) trip after `failTripCount` minutes; rate limits and outages get this long. */
export const SOFT_FAILURE_MINUTES = 15;

export const STATE_KEY = 'state';
export const SAVED_KEY = 'saved';
export const OVERRIDES_KEY = 'overrides';
export const LAST_KILL_KEY = 'last-kill';
const ALERTED_KEY = 'alerted';

export const freshState = (): GuardState => ({ tripped: false, reasons: [], hardFailures: 0, softFailures: 0 });

export async function loadState(kv: KV): Promise<GuardState> {
  let raw: string | null;
  try {
    raw = await kv.get(STATE_KEY);
  } catch (error) {
    // Without state the guard still measures usage and can still trip; it just starts counting
    // failures from zero.
    console.log(JSON.stringify({ budgetGuard: 'state-unreadable', error: (error as Error).message }));
    return freshState();
  }
  if (!raw) return freshState();
  try {
    return { ...freshState(), ...(JSON.parse(raw) as GuardState) };
  } catch {
    return { ...freshState(), tripped: true, trippedAt: new Date().toISOString(), reasons: ['guard state was corrupt'] };
  }
}

/**
 * Adds to the stored restore data and never removes from it. If the current record cannot be
 * read, the new data goes to its own key instead of overwriting the old one; restore reads all.
 */
export async function persistSaved(kv: KV, saved: SavedState, now: Date): Promise<void> {
  let existing: string | null;
  try {
    existing = await kv.get(SAVED_KEY);
  } catch {
    await kv.put(`${SAVED_KEY}-${now.toISOString()}`, JSON.stringify(saved));
    return;
  }
  let merged = saved;
  if (existing) {
    try {
      merged = mergeSaved(JSON.parse(existing), saved);
    } catch {
      await kv.put(`${SAVED_KEY}-${now.toISOString()}`, JSON.stringify(saved));
      return;
    }
  }
  await kv.put(SAVED_KEY, JSON.stringify(merged));
}

/**
 * Optional overrides in KV can only make the guard stricter, never looser, so a mistake or
 * a leaked write cannot switch the protection off. `forceTrip: true` trips immediately.
 */
export async function loadConfig(kv: KV): Promise<{ config: GuardConfig; forceTrip: boolean }> {
  const raw = await kv.get(OVERRIDES_KEY).catch(() => null);
  const config = { ...DEFAULT_CONFIG };
  if (!raw) return { config, forceTrip: false };
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(raw);
  } catch {
    return { config, forceTrip: true };
  }
  const lower = (key: keyof GuardConfig) => {
    const v = Number(o[key]);
    if (Number.isFinite(v) && v >= 0 && v < config[key]) config[key] = v;
  };
  lower('quotaTripFraction');
  lower('levelTripFraction');
  lower('tripOverageUsd');
  lower('hourlyBurstFraction');
  lower('aiHourlyNeuronLimit');
  lower('failTripCount');
  return { config, forceTrip: o.forceTrip === true };
}

/** Sends one alert email and records the outcome under `alert-result`, so a broken alert path is visible. */
async function alert(env: Env, subject: string, lines: string[]): Promise<void> {
  if (!env.ALERT || !env.ALERT_FROM || !env.ALERT_TO) return;
  let error: string | undefined;
  try {
    const { EmailMessage } = await import('cloudflare:email' as string);
    const raw = [
      `From: Budget guard <${env.ALERT_FROM}>`,
      `To: ${env.ALERT_TO}`,
      `Subject: ${subject}`,
      `Message-ID: <${crypto.randomUUID()}@${env.ALERT_FROM.split('@')[1]}>`,
      `Date: ${new Date().toUTCString()}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      ...lines,
    ].join('\r\n');
    await env.ALERT.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, raw));
  } catch (e) {
    error = (e as Error).message;
    console.log(JSON.stringify({ budgetGuard: 'alert-failed', error }));
  }
  await env.STATE.put('alert-result', JSON.stringify({ at: new Date().toISOString(), subject, ok: !error, error })).catch(
    () => undefined,
  );
}

/**
 * One-off checks requested through overrides, each run once per distinct overrides value:
 * - `"testAlert": true` sends a test email, to prove alerts reach the owner.
 * - `"selfTestScript": "budget-guard-canary..."` runs the real kill against that throwaway
 *   Worker only, with the guard's own token, to prove the token can do every step.
 */
async function runSelfTests(env: Env, fetchFn: typeof fetch, now: Date): Promise<void> {
  const raw = await env.STATE.get(OVERRIDES_KEY).catch(() => null);
  if (!raw || (await env.STATE.get('self-test-done').catch(() => null)) === raw) return;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw);
  } catch {
    return;
  }
  if (o.testAlert === true) {
    await alert(env, 'Budget guard test alert', ['This is a test. The budget guard can reach you by email.']);
  }
  const target = typeof o.selfTestScript === 'string' ? o.selfTestScript : '';
  if (target.startsWith('budget-guard-canary')) {
    const api = new CloudflareApi(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, budget(env));
    const result = await killAll(api, (saved) => env.STATE.put('self-test-saved', JSON.stringify(saved)), [target]);
    await env.STATE.put('self-test-result', JSON.stringify({ at: now.toISOString(), ...result, saved: undefined }));
  }
  await env.STATE.put('self-test-done', raw).catch(() => undefined);
}

const budget = (env: Env) => Number(env.REQUEST_BUDGET) || DEFAULT_REQUEST_BUDGET;

export async function runCheck(env: Env, fetchFn: typeof fetch, now = new Date()): Promise<GuardState> {
  const state = await loadState(env.STATE);
  const before = JSON.stringify(state);
  const wasTripped = state.tripped;
  const { config, forceTrip } = await loadConfig(env.STATE);

  // A broken self-test must never stop the real check.
  await runSelfTests(env, fetchFn, now).catch((error: Error) =>
    console.log(JSON.stringify({ budgetGuard: 'self-test-failed', error: error.message })),
  );

  if (!state.tripped) {
    const reasons: string[] = [];
    if (forceTrip) reasons.push('forced by overrides.forceTrip');
    try {
      const snapshot = await readSnapshot(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, now);
      const decision = decide(snapshot, config);
      reasons.push(...decision.reasons);
      state.hardFailures = 0;
      state.softFailures = 0;
      state.failingSince = undefined;
      state.lastError = undefined;
      console.log(
        JSON.stringify({
          budgetGuard: 'check',
          trip: decision.trip,
          overageUsd: Number(decision.overageUsd.toFixed(4)),
          worst: decision.worstFraction,
        }),
      );
    } catch (error) {
      const transient = error instanceof UsageReadError && error.transient;
      if (transient) state.softFailures += 1;
      else state.hardFailures += 1;
      state.failingSince ??= now.toISOString();
      state.lastError = (error as Error).message;
      console.log(JSON.stringify({ budgetGuard: 'check-failed', transient, error: state.lastError }));
      // One minute between runs, so the first failure counts as minute one.
      const minutes = (now.getTime() - Date.parse(state.failingSince)) / 60_000 + 1;
      if (state.hardFailures > 0 && minutes >= config.failTripCount) {
        reasons.push(`usage unreadable for ${Math.round(minutes)} minutes: ${state.lastError}`);
      } else if (minutes >= SOFT_FAILURE_MINUTES) {
        reasons.push(`usage unreadable for ${Math.round(minutes)} minutes (rate limit or outage): ${state.lastError}`);
      }
    }
    if (reasons.length > 0) {
      state.tripped = true;
      state.trippedAt = now.toISOString();
      state.reasons = reasons;
      // Store the trip before cutting anything, so a crash mid-kill still leaves it tripped.
      await env.STATE.put(STATE_KEY, JSON.stringify(state)).catch(() => undefined);
    }
  }

  if (state.tripped) {
    // Re-applied on every run while tripped, so anything switched back on is cut again.
    const api = new CloudflareApi(fetchFn, env.CF_API_TOKEN, env.ACCOUNT_ID, budget(env));
    const only = (env.KILL_ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const offset = Math.floor(now.getTime() / 60_000);
    const result = await killAll(api, (saved) => persistSaved(env.STATE, saved, now), only, offset);
    // Workers Free allows 1,000 KV writes a day, so write only when something changed.
    if (result.actions.length > 0 || result.errors.length > 0) {
      const previous = await env.STATE.get(LAST_KILL_KEY).catch(() => null);
      const same = previous && JSON.stringify(JSON.parse(previous).errors) === JSON.stringify(result.errors);
      if (result.actions.length > 0 || !same) {
        const lastKill: LastKill = { at: now.toISOString(), actions: result.actions, errors: result.errors };
        await env.STATE.put(LAST_KILL_KEY, JSON.stringify(lastKill)).catch(() => undefined);
      }
    }
    console.log(
      JSON.stringify({
        budgetGuard: 'tripped',
        reasons: state.reasons,
        actions: result.actions,
        errors: result.errors,
        unfinished: result.unfinished,
        requests: api.requestsUsed,
      }),
    );

    // One email per trip, and one more if cutting things failed.
    const alerted = (await env.STATE.get(ALERTED_KEY).catch(() => null)) ?? '';
    const trip = state.trippedAt ?? '';
    const marker = result.errors.length ? `${trip}:errors` : trip;
    const send = result.errors.length ? alerted !== marker : !alerted.startsWith(trip);
    if (send) {
      await alert(env, result.errors.length ? 'Budget guard: could not switch everything off' : 'Budget guard switched Cloudflare off', [
        `The budget guard tripped at ${state.trippedAt}.`,
        '',
        'Why:',
        ...state.reasons.map((r) => `- ${r}`),
        '',
        `Cut this run: ${result.actions.length ? result.actions.join(', ') : 'nothing new'}`,
        ...(result.errors.length ? ['', 'Errors:', ...result.errors.map((e) => `- ${e}`)] : []),
        '',
        'Everything stays off until restored: bun apps/budget-guard/scripts/restore.ts',
      ]);
      await env.STATE.put(ALERTED_KEY, marker).catch(() => undefined);
    }
  }

  // KV reads can be up to a minute stale. A run that started tripped never writes the state, so
  // a stale read right after a restore cannot put the old tripped state back.
  if (!wasTripped && !state.tripped && JSON.stringify(state) !== before) {
    await env.STATE.put(STATE_KEY, JSON.stringify(state)).catch((error: Error) => {
      console.log(JSON.stringify({ budgetGuard: 'state-unsaved', error: error.message, state }));
    });
  }
  return state;
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runCheck(env, fetch));
  },
};
