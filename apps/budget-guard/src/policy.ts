// Shutdown priorities for every Worker on the account. Reviewed by hand; see README.md.
//
// Owner decision, 2026-10-24 (cost firewall): financial safety comes before availability. Lower
// priorities are cut first. Any Worker not listed here counts as priority 1 and is flagged, so
// a new deployment can never sit outside the policy. The guard itself is never cut.
//
// Every entry is classified from what the Worker actually does, not from being missing. When you
// add one, say why in a comment and run `bun apps/budget-guard/scripts/check-policy.ts`.

export type Priority = 1 | 2 | 3 | 4;

/**
 * What an unlisted Worker gets: cut first. Deliberately the cost-safe choice (owner decision
 * 2026-10-24). It is never silent: the inventory marks it `unclassified`, every run logs it, cut
 * emails label it, and a daily email asks for a classification.
 */
export const UNCLASSIFIED_PRIORITY: Priority = 1;

/** Priority 1: experiments and games. */
const P1 = [
  'air-hockey',
  'bolt',
  'chess',
  'color-clash',
  'gravity-arena',
  'hangd',
  'hoop-rush',
  'ludo',
  'mind-games',
  'ox',
  'ritkaos',
  'salvo',
  'table-tennis',
  'zero',
  // Rehearsal copy of 8pixel-status-storage, deployed 2026-11-14 to prove the status data
  // migration before production (docs/operations/status-storage-migration.md in 8pixel-builder).
  // Nothing in production calls it. A cut keeps its Durable Object data; nothing is deleted.
  '8pixel-status-storage-review',
];

/** Priority 2: non-essential infrastructure. */
const P2 = ['ludvig-games', 'little-links', 'skills-ludvighedin'];

/** Priority 3: important applications. Cut last, but cut in a real emergency. */
const P3 = [
  'todus',
  'todus-production',
  'todus-server-v1',
  'todus-server-v1-production',
  'todus-server-v1-staging',
  'weblab-publisher',
  // Live data store of the public 8pixel status page (status.8pixel.app) since 2026-11-14: an EU
  // SQLite Durable Object holding the only current copy of incidents, uptime and checks. The page
  // on Vercel reaches it over workers.dev; without it the page shows "no data". Tiny cost
  // (hourly checks pre-launch, Durable Objects free allowance).
  '8pixel-status-storage',
  // Timer of the same status page: calls status.8pixel.app/api/cron/tick hourly (two-minute at
  // launch). Without it the page silently freezes. About 24 requests a day.
  '8pixel-status-scheduler',
  // Runport's outgoing transactional mail: the Railway mail gateway posts finished messages here
  // and Cloudflare Email Sending delivers them. A cut stops the product's mail.
  // The budget guard's own alerts do not use it (they have their own send_email binding).
  'runport-mail',
];

const REGISTERED = new Map<string, Priority>([
  ...P1.map((n) => [n, 1 as Priority] as const),
  ...P2.map((n) => [n, 2 as Priority] as const),
  ...P3.map((n) => [n, 3 as Priority] as const),
]);

/** The guard and any copy of it. Never cut by enforcement. */
export const isGuard = (name: string) => name.startsWith('todus-budget-guard');

export type Classification = 'guard' | 'registered' | 'unclassified';

export interface WorkerPolicy {
  priority: Priority;
  /** False when the name is not in this file. Treated as UNCLASSIFIED_PRIORITY and reported. */
  registered: boolean;
  classification: Classification;
}

export function policyFor(name: string): WorkerPolicy {
  if (isGuard(name)) return { priority: 4, registered: true, classification: 'guard' };
  const p = REGISTERED.get(name);
  return p
    ? { priority: p, registered: true, classification: 'registered' }
    : { priority: UNCLASSIFIED_PRIORITY, registered: false, classification: 'unclassified' };
}

/** Names that appear in more than one tier. Must stay empty (checked by tests). */
export const duplicateEntries = (): string[] => {
  const all = [...P1, ...P2, ...P3];
  return [...new Set(all.filter((n, i) => all.indexOf(n) !== i))].sort();
};

export interface PolicyCoverage {
  /** On the account but not in this file: they get UNCLASSIFIED_PRIORITY. */
  unclassified: string[];
  /** In this file but no longer on the account: harmless, but the list has drifted. */
  stale: string[];
  /** Guard Workers found on the account. */
  guards: string[];
}

/** Compares a list of Worker names (from the account) with this policy. Pure. */
export function policyCoverage(accountWorkers: string[]): PolicyCoverage {
  const names = [...new Set(accountWorkers)].sort();
  const present = new Set(names);
  return {
    unclassified: names.filter((n) => policyFor(n).classification === 'unclassified'),
    stale: [...REGISTERED.keys()].filter((n) => !present.has(n)).sort(),
    guards: names.filter(isGuard),
  };
}

export const registeredWorkers = () => [...REGISTERED.entries()].map(([name, priority]) => ({ name, priority }));

export const parseList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

/**
 * Native per-invocation limits, chosen from 7 days of real CPU use (2026-10-24): games peak at
 * about 220 ms and the Todus server at 433 ms. Each limit leaves 4-20x headroom.
 */
export const LIMITS_BY_PRIORITY: Record<1 | 2 | 3, { cpu_ms: number; subrequests?: number }> = {
  1: { cpu_ms: 1000, subrequests: 100 },
  2: { cpu_ms: 1000, subrequests: 200 },
  3: { cpu_ms: 10000 },
};
