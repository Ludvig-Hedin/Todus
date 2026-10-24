// Sets native CPU and subrequest limits on every registered Worker whose settings can be edited.
// Cloudflare refuses settings edits when the newest uploaded version is not the deployed one
// (for example a leftover budget-guard stub); those are listed and get limits at their next deploy.
//
//   bun apps/budget-guard/scripts/apply-limits.ts          # show what would change
//   bun apps/budget-guard/scripts/apply-limits.ts --apply  # apply
import { CloudflareApi } from '../src/actions';
import { buildInventory } from '../src/inventory';
import { LIMITS_BY_PRIORITY } from '../src/policy';
import { ACCOUNT_ID, localToken } from './token';

const apply = process.argv.includes('--apply');
const token = localToken();
const api = new CloudflareApi(fetch, token, ACCOUNT_ID, 10_000);
const inv = await buildInventory(api, new Date());
for (const w of Object.values(inv.workers).sort((a, b) => a.name.localeCompare(b.name))) {
  if (w.priority === 4) continue;
  if (!w.registered) {
    console.log(`skip ${w.name}: not in policy.ts yet`);
    continue;
  }
  const want = LIMITS_BY_PRIORITY[w.priority as 1 | 2 | 3];
  if (w.cpuLimitMs && w.cpuLimitMs <= want.cpu_ms) {
    console.log(`ok   ${w.name}: cpu_ms ${w.cpuLimitMs}`);
    continue;
  }
  if (w.latestIsDeployed === false) {
    console.log(`lock ${w.name}: newest version is not deployed; set limits at its next deploy`);
    continue;
  }
  if (!apply) {
    console.log(`would set ${w.name}: ${JSON.stringify(want)}`);
    continue;
  }
  const form = new FormData();
  form.append('settings', new Blob([JSON.stringify({ limits: want })], { type: 'application/json' }));
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${w.name}/settings`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const json: any = await res.json().catch(() => ({}));
  console.log(json.success ? `set  ${w.name}: ${JSON.stringify(json.result?.limits)}` : `FAIL ${w.name}: ${JSON.stringify(json.errors)}`);
}
