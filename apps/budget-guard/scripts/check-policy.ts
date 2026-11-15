// Policy coverage check: compares the Workers on the account with src/policy.ts.
// Read-only: one paginated list call, nothing is changed. Exits 1 when a Worker is unclassified,
// so it can gate a deploy or run by hand after adding a Worker.
//
//   bun apps/budget-guard/scripts/check-policy.ts                 # check the live account
//   bun apps/budget-guard/scripts/check-policy.ts --write-fixture # also refresh the test snapshot
import { writeFileSync } from 'node:fs';
import { CloudflareApi } from '../src/actions';
import { policyCoverage, policyFor, UNCLASSIFIED_PRIORITY } from '../src/policy';
import { ACCOUNT_ID, localToken } from './token';

const api = new CloudflareApi(fetch, localToken(), ACCOUNT_ID, 60);
const names = (await api.list<any>(`/accounts/${ACCOUNT_ID}/workers/scripts`)).map((s) => String(s.id)).sort();
const coverage = policyCoverage(names);

console.table(
  names
    .map((name) => ({ worker: name, ...policyFor(name) }))
    .sort((a, b) => a.priority - b.priority || a.worker.localeCompare(b.worker))
    .map(({ worker, priority, classification }) => ({ worker, priority, classification })),
);
console.log(`Workers on the account: ${names.length} (API requests: ${api.requestsUsed})`);
console.log('Guard (never cut):', coverage.guards.join(', ') || 'NONE FOUND');
console.log('Listed but not on the account:', coverage.stale.join(', ') || 'none');

if (process.argv.includes('--write-fixture')) {
  const path = new URL('../test/fixtures/account-workers.json', import.meta.url);
  writeFileSync(path, JSON.stringify({ capturedAt: new Date().toISOString(), source: `Cloudflare API workers list (read-only), account ${ACCOUNT_ID}`, workers: names }, null, 2) + '\n');
  console.log('Wrote', path.pathname);
}

if (coverage.unclassified.length) {
  console.error(`UNCLASSIFIED (treated as priority ${UNCLASSIFIED_PRIORITY}, cut first): ${coverage.unclassified.join(', ')}`);
  console.error('Classify each in apps/budget-guard/src/policy.ts with a reason.');
  process.exit(1);
}
console.log('Every Worker on the account is classified.');
