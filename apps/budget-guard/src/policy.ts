// Which Workers enforcement may ever touch. Reviewed by hand; see README.md "Protected Workers".
//
// Owner decision, 2026-10-24: monitoring must never shut down production. Enforcement acts only
// on Workers that are explicitly allowlisted AND not protected. The allowlist is empty until the
// owner approves one. A protected Worker is never touched, even if it is also allowlisted.

/** Exact names that are always protected. */
export const PROTECTED_WORKERS = new Set([
  'todus-production',
  'todus-server-v1-production',
  'todus-server-v1-staging',
  'todus-server-v1',
  'todus',
  'zero',
  'sajt-status',
  'weblab-publisher',
  'todus-budget-guard',
  'ludvig-games',
  'skills-ludvighedin',
  'little-links',
]);

/**
 * Name prefixes that are always protected: every Todus service (product, auth, billing, email
 * processing, the guard itself and any copy of it) and every Weblab service (publishing).
 */
export const PROTECTED_PREFIXES = ['todus', 'weblab', 'sajt', 'zero'];

export function isProtected(name: string, extra: string[] = []): boolean {
  const n = name.trim().toLowerCase();
  if (!n) return true;
  if (PROTECTED_WORKERS.has(n) || extra.includes(n)) return true;
  return PROTECTED_PREFIXES.some((p) => n.startsWith(p));
}

export const parseList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

export interface Targets {
  /** Allowlisted and not protected. The only Workers enforcement may touch. */
  eligible: string[];
  /** Allowlisted by mistake but protected; reported, never touched. */
  refused: string[];
}

export function resolveTargets(allowlist: string[], extraProtected: string[] = []): Targets {
  const eligible: string[] = [];
  const refused: string[] = [];
  for (const name of new Set(allowlist)) (isProtected(name, extraProtected) ? refused : eligible).push(name);
  return { eligible: eligible.sort(), refused: refused.sort() };
}
