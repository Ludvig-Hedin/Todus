// Puts back everything enforcement cut, from the restore data it saved in KV.
//
//   bun apps/budget-guard/scripts/restore.ts            # real guard
//   bun apps/budget-guard/scripts/restore.ts --env test # test guard
//   add --force to restore even though usage would make enforcement eligible again
//
// Restore data is never deleted: each record is copied to `archive/...` and read back before
// the live key is cleared. Parts that fail keep their live record so a rerun can retry them.

import { CloudflareApi, emptySaved, mergeSaved, type SavedState } from '../src/actions';
import { assess } from '../src/monitor';
import { parsePlan } from '../src/plan';
import { restoreAll } from '../src/restore';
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
// A local script is not bound by the Workers per-run request limit.
const api = new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000);
const kvBase = `/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${ns}`;
const kvUrl = (key: string) => `https://api.cloudflare.com/client/v4${kvBase}/values/${encodeURIComponent(key)}`;

async function kvGet(key: string): Promise<string | null> {
  const res = await fetch(kvUrl(key), { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV read ${key}: ${res.status}`);
  return res.text();
}
async function kvPut(key: string, value: string): Promise<void> {
  const res = await fetch(kvUrl(key), {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
    body: value,
  });
  if (!res.ok) throw new Error(`KV write ${key}: ${res.status}`);
}
async function kvDelete(key: string): Promise<void> {
  await fetch(kvUrl(key), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
}
const keysWith = async (prefix: string) =>
  (await api.call<any[]>('GET', `${kvBase}/keys?prefix=${encodeURIComponent(prefix)}`)).map((k) => String(k.name));

// Current restore data lives under "enforcement/saved*". "saved*" is from the old guard.
const savedKeys = [...(await keysWith('enforcement/saved')), ...(await keysWith('saved'))].sort();
let saved: SavedState = emptySaved();
for (const key of savedKeys) {
  const raw = await kvGet(key);
  if (raw) saved = mergeSaved(saved, JSON.parse(raw));
}
console.log(`Restore records: ${savedKeys.join(', ') || 'none'}`);

if (!force) {
  try {
    const a = assess(await readSnapshot(fetch, token, ACCOUNT_ID), parsePlan(process.env.PLAN));
    if (a.enforceReasons.length) {
      console.log(`Refusing: enforcement would be eligible again (${a.enforceReasons.join(' | ')}). Use --force to override.`);
      process.exit(1);
    }
  } catch (error) {
    console.log(`Usage could not be read (${(error as Error).message}); restoring anyway, a read failure never blocks a restore.`);
  }
}

// Clear the enforcement flag first, so the next run does not cut again mid-restore.
const stateRaw = await kvGet('monitor/state');
if (stateRaw) {
  const state = JSON.parse(stateRaw);
  state.enforcement = { active: false, restoredAt: new Date().toISOString() };
  state.trigger = undefined;
  await kvPut('monitor/state', JSON.stringify(state));
}
await kvDelete('overrides');

// The guard reads KV through a cache that can be up to 60 s old.
const waitSeconds = Number(process.env.RESTORE_WAIT_SECONDS ?? 90);
console.log(`Waiting ${waitSeconds}s for the guard to see the new state...`);
await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));

const result = await restoreAll(api, saved);
for (const r of result.restored) console.log('restored', r);
for (const r of result.skipped) console.log('already fine', r);

if (result.errors.length) {
  console.log('Some parts failed; restore data kept, run again to retry:\n' + result.errors.join('\n'));
  process.exit(1);
}
const stamp = new Date().toISOString();
for (const key of savedKeys) {
  const raw = await kvGet(key);
  if (raw === null) continue;
  await kvPut(`archive/${key}-${stamp}`, raw);
  if ((await kvGet(`archive/${key}-${stamp}`)) !== raw) throw new Error(`archive of ${key} not verified; kept it`);
  await kvDelete(key);
}
console.log('Everything restored. Restore records archived under archive/.');
