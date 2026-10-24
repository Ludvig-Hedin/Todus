// Puts back what enforcement cut. Needs the owner's explicit approval: run with --yes.
//
//   bun apps/budget-guard/scripts/restore.ts --yes                  # everything, priority 3 first
//   bun apps/budget-guard/scripts/restore.ts --yes --only chess,ox  # just these Workers
//   bun apps/budget-guard/scripts/restore.ts --yes --env test       # the test guard
//
// Order: important apps (priority 3) first, then 2, then 1, with a health check after each
// group; it stops at the first unhealthy group. It records an approval so the guard does not
// cut the same Workers again for the same reason this billing period: only a HIGHER stage acts,
// and restored Workers are exempt from targeted cuts for 6 hours. Nothing is restored
// automatically at the next billing period.
//
// Restore data is never deleted: each record is copied to `archive/...` and read back first.

import { CloudflareApi, emptySaved, mergeSaved, type SavedState } from '../src/actions';
import { periodStart, type Approval, type StageIndex } from '../src/firewall';
import { policyFor } from '../src/policy';
import { restoreAll } from '../src/restore';
import { kvClient, NAMESPACES } from './kv';
import { ACCOUNT_ID, localToken } from './token';

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const envName = flag('--env') ?? 'production';
const only = flag('--only')?.split(',').map((s) => s.trim()).filter(Boolean);
const ns = NAMESPACES[envName];
if (!ns) throw new Error(`Unknown --env ${envName}`);
if (!args.includes('--yes')) {
  console.log('Restore needs explicit approval. Re-run with --yes.');
  process.exit(2);
}

const token = localToken();
const kv = kvClient(ns, token);
const api = new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000);

// Current restore data lives under "enforcement/saved*", older under "saved*".
const savedKeys = [...(await kv.keys('enforcement/saved')), ...(await kv.keys('saved'))].filter((k) => !k.includes('saved-history/')).sort();
let saved: SavedState = emptySaved();
const unreadable: string[] = [];
for (const key of savedKeys) {
  const raw = await kv.get(key);
  if (!raw) continue;
  try {
    saved = mergeSaved(saved, JSON.parse(raw));
  } catch {
    unreadable.push(key);
  }
}
// Fall back to the newest history copy when no live record is readable.
if (savedKeys.length === unreadable.length) {
  const history = (await kv.keys('enforcement/saved-history/')).sort();
  for (const key of history.reverse()) {
    try {
      saved = mergeSaved(saved, JSON.parse((await kv.get(key)) ?? ''));
      console.log(`Using history copy ${key}`);
      break;
    } catch {
      unreadable.push(key);
    }
  }
}
if (unreadable.length) console.log(`Skipped unreadable records: ${unreadable.join(', ')}`);

const enfRaw = await kv.get('enforcement/state');
const enf = enfRaw ? JSON.parse(enfRaw) : { cuts: {} };
const stateRaw = await kv.get('monitor/state');
const state = stateRaw ? JSON.parse(stateRaw) : null;

const workers = new Set<string>([
  ...Object.keys(enf.cuts ?? {}),
  ...Object.keys(saved.versions),
  ...Object.keys(saved.schedules),
  ...Object.keys(saved.subdomains),
  ...saved.domains.map((d) => d.service),
  ...saved.routes.map((r) => r.script),
]);
const chosen = [...workers].filter((w) => !only || only.includes(w));
if (chosen.length === 0) {
  console.log('Nothing to restore.');
  process.exit(0);
}

// Approval first, so the guard's next run does not cut the same Workers again mid-restore.
const now = new Date();
const anchor = Number(process.env.BILLING_ANCHOR_DAY ?? 24);
const stage = (state?.lastReading?.stage ?? 0) as StageIndex;
const approval: Approval = {
  at: now.toISOString(),
  periodStart: periodStart(now, anchor).toISOString(),
  approvedStage: stage,
  exemptUntil: Object.fromEntries(chosen.map((w) => [w, new Date(now.getTime() + 6 * 3_600_000).toISOString()])),
};
await kv.put('enforcement/approval', JSON.stringify(approval));
console.log(`Approval recorded: stage ${stage} accepted this period; ${chosen.length} Worker(s) exempt from targeted cuts for 6 h.`);
const waitSeconds = Number(process.env.RESTORE_WAIT_SECONDS ?? 70);
console.log(`Waiting ${waitSeconds}s for the guard to see it...`);
await new Promise((r) => setTimeout(r, waitSeconds * 1000));

async function healthy(names: string[]): Promise<string[]> {
  const bad: string[] = [];
  const domains = await api.list<any>(`/accounts/${ACCOUNT_ID}/workers/domains`);
  for (const name of names) {
    const host = domains.find((d) => d.service === name)?.hostname;
    if (!host) continue;
    const res = await fetch(`https://${host}/`, { redirect: 'manual' }).catch(() => null);
    if (!res || res.status >= 500) bad.push(`${name} (${host}: ${res?.status ?? 'unreachable'})`);
  }
  return bad;
}

const errors: string[] = [];
for (const priority of [3, 2, 1]) {
  const group = chosen.filter((w) => policyFor(w).priority === priority);
  if (group.length === 0) continue;
  console.log(`\nPriority ${priority}: ${group.join(', ')}`);
  const result = await restoreAll(api, saved, group);
  for (const r of result.restored) console.log('  restored', r);
  for (const r of result.skipped) console.log('  already fine', r);
  errors.push(...result.errors);
  for (const w of group) if (!result.errors.some((e) => e.includes(w))) delete enf.cuts?.[w];
  await new Promise((r) => setTimeout(r, 10_000));
  const bad = await healthy(group);
  if (bad.length) {
    console.log(`  Unhealthy after restore: ${bad.join(', ')}. Stopping before lower priorities.`);
    errors.push(...bad.map((b) => `unhealthy ${b}`));
    break;
  }
}
await kv.put('enforcement/state', JSON.stringify(enf));
// Forget targeted-cut escalation for what was restored.
if (state?.trackers?.offenderLevels) {
  for (const w of chosen) delete state.trackers.offenderLevels[w];
  await kv.put('monitor/state', JSON.stringify(state));
}

if (errors.length) {
  console.log('\nSome parts failed; restore data kept, run again to retry:\n' + errors.join('\n'));
  process.exit(1);
}
if (!only) {
  const stamp = now.toISOString();
  for (const key of savedKeys.filter((k) => !unreadable.includes(k))) {
    const raw = await kv.get(key);
    if (raw === null) continue;
    await kv.put(`archive/${key}-${stamp}`, raw);
    if ((await kv.get(`archive/${key}-${stamp}`)) !== raw) throw new Error(`archive of ${key} not verified; kept it`);
    await kv.delete(key);
  }
  console.log('\nEverything restored. Restore records archived under archive/.');
} else {
  console.log('\nRestored the chosen Workers. Restore records kept for the rest.');
}
