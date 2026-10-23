# Cloudflare budget guard

A cron Worker (`todus-budget-guard`, every 15 minutes) that watches the whole Cloudflare
account's usage and emails the owner before anything gets expensive or runs out.

**Owner decision, 2026-10-24** (supersedes "switch everything off rather than pay" from
2026-10-22): a budget guard must never become a bigger risk than the costs it prevents.
Monitoring never changes anything. Enforcement is off, its allowlist is empty, and the code
swap is off. Each needs the owner's explicit approval before it changes.

## Incident that led here (2026-10-23)

The old guard tripped at 18:06 UTC on a burst of 15,651 Durable Objects requests in one hour
from the `table-tennis` and `air-hockey` games. That was 1.4% of the *Paid* monthly
allowance; on Workers Free Durable Objects cannot bill at all (100,000 requests a day, then
requests fail). It then detached every custom domain and route, turned off workers.dev links
and crons, and replaced the code of all 23 other Workers with a 503 stub, including
todus.app, api.todus.app, the Weblab publisher and the status page. Production was down for
about 5½ hours until it was restored on 2026-10-23 23:30 UTC.

While tripped, it re-saved restore data for three queues it could never pause (their 4-day
retention is invalid on Free) every minute. That made 686 KV writes in the guard's own
namespace that day, out of 1,000 free, which caused Cloudflare's "50% of daily KV" email.
All other KV use on the account is under 100 operations a day.

## What can cost money

Verified 2026-10-24 on developers.cloudflare.com. The account is on **Workers Free**:

| Product | Free allowance | Over the allowance |
|---|---|---|
| Workers requests | 100,000 / day | requests fail |
| KV | 100,000 reads, 1,000 writes / deletes / lists a day, 1 GB | operations fail |
| Durable Objects (SQLite) | 100,000 requests, 13,000 GB-s, 5M rows read, 100,000 written a day, 5 GB | operations fail |
| D1 | 5M rows read, 100,000 written a day, 5 GB | queries fail |
| Queues | 10,000 operations a day, 24 h retention | fails |
| Workers AI | 10,000 neurons a day | fails |
| Workflows | 3,000 steps a day | fails |
| **R2** | **10 GB-month, 1M Class A, 10M Class B a month** | **bills** |

Daily allowances reset at 00:00 UTC. On Free, **R2 is the only thing that can bill**. Setting
`PLAN` to `paid` switches the guard to the Paid monthly model in `src/meters.ts`.

## Monitoring

Every run reads account-wide usage from the GraphQL Analytics API (two requests, 19 datasets),
validates it and grades each meter against the plan:

| Level | Share of the free amount |
|---|---|
| info | 50% |
| warning | 75%, or a daily meter on course to run out before 00:00 UTC at the current rate |
| critical | 90% |
| enforce | 95% of a meter that **bills**, or an estimated charge of $0.50 |

Daily meters are measured since 00:00 UTC, monthly ones over the trailing 31 days, storage as
the latest level. A projection can raise a warning but never anything higher.

Alerts go by email (Email Routing, free). One email per run at most. A higher level is sent at
once, the same level at most once a day, and one "back to normal" line when a meter falls
below 50% (for daily meters, usually right after 00:00 UTC).

When usage cannot be read (API error, 429, timeout, network, malformed or missing data, bad
numbers, stale analytics, corrupt KV state) the guard:

1. retries inside the run with backoff and jitter (1 s, 3 s) for errors that usually clear,
2. marks itself **degraded**, keeps the last valid snapshot, and backs off between runs
   (15 min doubling up to 2 hours),
3. emails once after an hour of failures and once when it recovers,
4. **changes nothing**. Missing data is never read as zero or as a breach.

KV use: two reads per run (state and overrides), and a write only when something changes or
once an hour as a heartbeat. About 200 reads and 30 writes a day.

## Enforcement (off)

Runs only when all of these hold:

- `ENFORCEMENT` is `"on"`,
- this run read usage successfully and the snapshot is under 30 minutes old,
- a meter that bills is at the enforce level, confirmed by a second reading at least 10
  minutes later (or a manual `forceTrip` override),
- the Worker is in `ENFORCEMENT_ALLOWLIST` and is not protected,
- it holds the enforcement lock,
- its restore data was stored in KV and read back before the cut.

It then detaches the Worker's custom domains and routes, turns off workers.dev links and crons,
and pauses queues whose consumers are all in scope. Replacing code with the stub also needs
`ENFORCEMENT_STUB` `"on"`. It stays in force until `scripts/restore.ts` is run.

**Protected Workers** are never touched, even if allowlisted (`src/policy.ts`):
todus-production, todus-server-v1-production, todus-server-v1-staging, todus-server-v1,
todus, zero, sajt-status, weblab-publisher, todus-budget-guard, ludvig-games,
skills-ludvighedin, little-links, and every name starting with `todus`, `weblab`, `sajt` or
`zero`.

Candidate allowlist, **not approved**: air-hockey, bolt, chess, color-clash, gravity-arena,
hangd, hoop-rush, ludo, ox, ritkaos, salvo, table-tennis. None of them binds R2, so on Free
cutting them would save no money. The only billing risk, the `threads` R2 bucket, belongs to
the protected Todus server.

## Commands

```bash
bun test --cwd apps/budget-guard                     # unit and scenario tests
bun apps/budget-guard/scripts/report.ts              # status, live usage, protection, enforcement
bun apps/budget-guard/scripts/restore.ts             # put back what enforcement cut
cd apps/budget-guard && npx wrangler deploy --env="" # deploy the guard
```

Overrides in KV key `overrides` (namespace `4b0c88cdf5354e52a3f9599392b83608`) can only
tighten thresholds. `{"testAlert": true, "n": 1}` sends one test email per distinct value.

Restore data lives under `enforcement/saved` (and `saved` from the old guard). It is never
deleted: `restore.ts` copies each record to `archive/...` and reads it back before clearing it.

`env.test` and `canary/` prove enforcement and restore against the throwaway
`budget-guard-canary` Worker only. Delete both deployed copies after a test.

## Known limits

- R2 S3 API keys reach R2 without a Worker, so no Worker cut can stop that usage.
- Analytics lag: about 70 s for requests and R2, about 20 minutes for Durable Objects.
- KV has no compare-and-set. The enforcement lock is best effort; every cut is idempotent.
  Two runs at the same moment could send the same alert twice.
- The old guard left a stub as the newest *uploaded* version of 22 Workers; the real version
  is deployed. A `wrangler deploy` from source replaces both. Prefer that over dashboard or
  `secret put` edits until each Worker has been redeployed once.

## Token

Secret `CF_API_TOKEN`, an account-owned API token with Account Analytics Read, Workers Scripts
Edit, Queues Edit, Workers Routes Edit and Zone Read. Monitoring needs only Analytics Read.
