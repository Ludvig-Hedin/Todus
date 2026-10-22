// Puts back everything the guard cut, from the restore data it saved in KV.
//
//   bun apps/budget-guard/scripts/restore.ts            # real guard
//   bun apps/budget-guard/scripts/restore.ts --env test # test guard
//   add --force to restore even though usage would trip the guard again
//
// It refuses by default when current usage would trip again, because the guard would only
// cut everything off again a minute later.

import { CloudflareApi, emptySaved, mergeSaved, type SavedState } from '../src/actions';
import { decide } from '../src/meters';
import { readSnapshot } from '../src/usage';
import { ACCOUNT_ID, localToken } from './token';

const NAMESPACES: Record<string, string> = {
  production: '4b0c88cdf5354e52a3f9599392b83608',
  test: '225db1486d444278814252e77dc465ec',
};

const args = process.argv.slice(2);
const envName = args.includes('--env') ? args[args.indexOf('--env') + 1] : 'production';
const force = args.includes('--force');
const ns = NAMESPACES[envName];
if (!ns) throw new Error(`Unknown --env ${envName}`);

const token = localToken();
const api = new CloudflareApi(fetch, token, ACCOUNT_ID);
const kvBase = `/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${ns}`;

async function kvGet(key: string): Promise<string | null> {
  const res = await fetch(`https://api.cloudflare.com/client/v4${kvBase}/values/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV read ${key}: ${res.status}`);
  return res.text();
}
async function kvPut(key: string, value: string): Promise<void> {
  const res = await fetch(`https://api.cloudflare.com/client/v4${kvBase}/values/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
    body: value,
  });
  if (!res.ok) throw new Error(`KV write ${key}: ${res.status}`);
}
async function kvDelete(key: string): Promise<void> {
  await fetch(`https://api.cloudflare.com/client/v4${kvBase}/values/${encodeURIComponent(key)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
}

const state = JSON.parse((await kvGet('state')) ?? '{}');
console.log(`Guard ${state.tripped ? `tripped at ${state.trippedAt}` : 'is not tripped'}.`);
if (state.reasons?.length) console.log('Reasons:', state.reasons.join(' | '));

// Restore data lives under "saved" and, if a write ever failed, under "saved-<time>" keys.
const savedKeys = (await api.call<any[]>('GET', `${kvBase}/keys?prefix=saved`)).map((k) => String(k.name));
let saved: SavedState = emptySaved();
for (const key of savedKeys.sort()) {
  const raw = await kvGet(key);
  if (raw) saved = mergeSaved(saved, JSON.parse(raw));
}

if (!force) {
  let reasons: string[] = [];
  try {
    reasons = decide(await readSnapshot(fetch, token, ACCOUNT_ID)).reasons;
  } catch (error) {
    reasons = [`usage could not be read: ${(error as Error).message}`];
  }
  if (reasons.length) {
    console.log(`Refusing: the guard would trip again (${reasons.join(' | ')}). Use --force to override.`);
    process.exit(1);
  }
}

// Mark the guard as not tripped first, so its next run does not cut things again mid-restore.
// Overrides are cleared too, since a leftover forceTrip would trip it straight away.
await kvDelete('overrides');
await kvPut(
  'state',
  JSON.stringify({ tripped: false, reasons: [], hardFailures: 0, softFailures: 0, restoredAt: new Date().toISOString() }),
);

// The guard reads KV through a cache that can be up to 60 s old, and one run takes up to about
// 30 s. Wait until no run can still be working from the old "tripped" state.
const waitSeconds = Number(process.env.RESTORE_WAIT_SECONDS ?? 120);
console.log(`Waiting ${waitSeconds}s for the guard to see the new state...`);
await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));

const errors: string[] = [];
const step = async (what: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
    console.log('restored', what);
  } catch (error) {
    errors.push(`${what}: ${(error as Error).message}`);
  }
};

// Real code first, then the ways in, so no request reaches the stub after the doors open.
for (const [script, versions] of Object.entries(saved.versions)) {
  await step(`code ${script}`, () =>
    api.call('POST', `/accounts/${ACCOUNT_ID}/workers/scripts/${script}/deployments`, {
      strategy: 'percentage',
      versions,
      annotations: { 'workers/message': 'Restored after budget guard trip' },
    }),
  );
}
for (const d of saved.domains) {
  await step(`domain ${d.hostname} -> ${d.service}`, () => api.call('PUT', `/accounts/${ACCOUNT_ID}/workers/domains`, d));
}
for (const r of saved.routes) {
  await step(`route ${r.pattern} -> ${r.script}`, () =>
    api.call('POST', `/zones/${r.zoneId}/workers/routes`, { pattern: r.pattern, script: r.script }),
  );
}
for (const [script, flags] of Object.entries(saved.subdomains)) {
  await step(`workers.dev ${script}`, () => api.call('POST', `/accounts/${ACCOUNT_ID}/workers/scripts/${script}/subdomain`, flags));
}
for (const [script, crons] of Object.entries(saved.schedules)) {
  await step(`crons ${script}`, () =>
    api.call('PUT', `/accounts/${ACCOUNT_ID}/workers/scripts/${script}/schedules`, crons.map((cron) => ({ cron }))),
  );
}
for (const [queueId, name] of Object.entries(saved.queues)) {
  await step(`queue ${name}`, async () => {
    const q = await api.call<any>('GET', `/accounts/${ACCOUNT_ID}/queues/${queueId}`);
    await api.call('PATCH', `/accounts/${ACCOUNT_ID}/queues/${queueId}`, {
      queue_name: name,
      settings: { ...q.settings, delivery_paused: false },
    });
  });
}

if (errors.length) {
  // Keep the restore data so the failed parts can be retried by running this again.
  console.log('Some parts failed; restore data kept, run again to retry:\n' + errors.join('\n'));
  process.exit(1);
}
for (const key of savedKeys) await kvDelete(key);
await kvDelete('alerted');
console.log('Everything restored.');
