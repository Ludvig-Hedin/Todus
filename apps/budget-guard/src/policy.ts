// Shutdown priorities for every Worker on the account. Reviewed by hand; see README.md.
//
// Owner decision, 2026-10-24 (cost firewall): financial safety comes before availability. Lower
// priorities are cut first. Any Worker not listed here counts as priority 1 and is flagged, so
// a new deployment can never sit outside the policy. The guard itself is never cut.

export type Priority = 1 | 2 | 3 | 4;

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
];

/** Priority 2: non-essential infrastructure. */
const P2 = ['ludvig-games', 'little-links', 'skills-ludvighedin'];

/** Priority 3: important applications. Cut last, but cut in a real emergency. */
const P3 = ['todus', 'todus-production', 'todus-server-v1', 'todus-server-v1-production', 'todus-server-v1-staging', 'weblab-publisher'];

const REGISTERED = new Map<string, Priority>([
  ...P1.map((n) => [n, 1 as Priority] as const),
  ...P2.map((n) => [n, 2 as Priority] as const),
  ...P3.map((n) => [n, 3 as Priority] as const),
]);

/** The guard and any copy of it. Never cut by enforcement. */
export const isGuard = (name: string) => name.startsWith('todus-budget-guard');

export interface WorkerPolicy {
  priority: Priority;
  /** False when the name is not in this file. Treated as priority 1 and reported. */
  registered: boolean;
}

export function policyFor(name: string): WorkerPolicy {
  if (isGuard(name)) return { priority: 4, registered: true };
  const p = REGISTERED.get(name);
  return p ? { priority: p, registered: true } : { priority: 1, registered: false };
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
