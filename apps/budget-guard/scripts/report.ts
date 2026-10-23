// Operational summary: monitoring status, current usage, protection and enforcement state.
// Usage: bun apps/budget-guard/scripts/report.ts

import { assess, pct } from '../src/monitor';
import { parsePlan } from '../src/plan';
import { parseList, PROTECTED_PREFIXES, PROTECTED_WORKERS, resolveTargets } from '../src/policy';
import { readSnapshot } from '../src/usage';
import { ACCOUNT_ID, localToken } from './token';

const NS = '4b0c88cdf5354e52a3f9599392b83608';
const token = localToken();
const config = new Function(`return (${await Bun.file(new URL('../wrangler.jsonc', import.meta.url)).text()})`)();
const vars = config.vars ?? {};

const res = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${NS}/values/monitor%2Fstate`,
  { headers: { Authorization: `Bearer ${token}` } },
);
const state = res.ok ? await res.json() : null;

console.log('== Monitoring');
console.log('Status:', state?.status ?? 'no state yet', '| last successful check:', state?.lastSuccessAt ?? '-', '| written:', state?.writtenAt ?? '-');
if (state?.lastError) console.log('Recent error:', state.lastError, 'since', state.failingSince);
if (state?.lastNotification) console.log('Last email:', state.lastNotification.at, state.lastNotification.subject, state.lastNotification.ok ? 'sent' : `FAILED ${state.lastNotification.error}`);

const plan = parsePlan(vars.PLAN);
console.log(`\n== Live usage (plan: ${plan})`);
try {
  const a = assess(await readSnapshot(fetch, token, ACCOUNT_ID), plan);
  console.table(
    [...a.findings]
      .sort((x, y) => y.fraction - x.fraction)
      .map((f) => ({
        meter: f.label,
        window: f.window,
        used: Number(f.value.toPrecision(5)),
        limit: f.limit,
        share: pct(f.fraction),
        projected: f.projectedFraction === undefined ? '' : pct(f.projectedFraction),
        bills: f.billable ? 'yes' : 'no',
        level: f.level,
      })),
  );
  console.log('Estimated charge above plan: $' + a.overageUsd.toFixed(4));
  console.log('Enforcement eligible now:', a.enforceReasons.length ? a.enforceReasons.join(' | ') : 'no');
} catch (error) {
  console.log('Usage unreadable:', (error as Error).message);
}

const targets = resolveTargets(parseList(vars.ENFORCEMENT_ALLOWLIST), parseList(vars.PROTECTED_EXTRA));
console.log('\n== Enforcement');
console.log('Switch:', vars.ENFORCEMENT === 'on' ? 'ON' : 'off', '| stub swap:', vars.ENFORCEMENT_STUB === 'on' ? 'ON' : 'off');
console.log('Protected:', [...PROTECTED_WORKERS].join(', '), `+ any name starting ${PROTECTED_PREFIXES.join('/')}`);
console.log('Eligible:', targets.eligible.join(', ') || 'none (empty allowlist)');
if (targets.refused.length) console.log('Refused (protected but allowlisted):', targets.refused.join(', '));
console.log('State:', JSON.stringify(state?.enforcement ?? { active: false }));
console.log('Restore readiness: restore data is written and read back before every cut; scripts/restore.ts puts it back.');
