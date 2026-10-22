# Cloudflare budget guard

Owner decision, 2026-10-22: the Cloudflare account must never cost more than 100 SEK a month,
ideally nothing, and it is better to switch everything off than to pay. Cloudflare has no hard
spending cap (budget alerts only send email), so this Worker is our own hard stop.

## Where money can come from

Verified 2026-10-22: the account is on the **Workers Free plan** (Cloudflare refuses new
KV-backed Durable Objects "with a free plan"). On Free, Workers, Pages Functions, Durable
Objects, KV, Queues, D1, Workers AI and Logs stop at their daily limits instead of billing.
What can still bill:

- **R2**, enabled on 2026-10-22 (10 GB, 1M Class A and 10M Class B operations free per month).
- Anything that is later moved to a paid plan (Workers Paid is $5/month plus usage).
- Fixed items outside this guard: domain renewals, VAT.

The guard measures every usage product anyway, so it keeps protecting the account if the plan
is ever upgraded.

## What it does

Every minute it reads the whole account's usage from the GraphQL Analytics API (every Worker,
Pages Functions, Durable Objects, KV, Queues, R2, Workers AI, Vectorize, D1, Workflows, Browser
Rendering, Containers) and trips when **any** of these is true:

| Rule | Default |
|---|---|
| A usage meter reaches a share of its monthly allowance (trailing 31 days, covers any billing cycle) | 80% |
| Stored data (R2, KV, D1, Durable Objects, Vectorize) reaches a share of its free amount | 95% |
| The current and previous clock hour use a share of a monthly allowance (floods) | 1% |
| Workers AI neurons in those hours | 20,000 |
| Estimated charge above the plan, including Workers AI's daily allowance | $0.50 |
| Usage cannot be read: bad token, schema change, a full page of rows | for 5 minutes |
| Usage cannot be read: rate limit, outage, analytics older than 2 hours | for 15 minutes |
| KV key `overrides` holds `{"forceTrip": true}` or is not valid JSON | at once |

Tripping does two things to every Worker on the account except the guard, and repeats them every
minute while tripped, so a redeploy cannot switch anything back on:

1. **Closes every way in:** detaches Custom Domains, removes zone routes, turns off workers.dev
   and preview URLs, removes cron triggers, pauses queue delivery. Requests that never reach a
   Worker are not billed (measured: 600 requests to a cut Worker counted 2).
2. **Swaps the code for a stub** that answers 503 and keeps every Durable Object and Workflow
   class name, so data stays bound. A new deployment restarts Durable Objects, which stops alarm
   loops, open WebSockets and anything else already running (measured: a 2-second alarm loop
   stopped at the swap). Alarms are kept, re-armed once a day, so schedules survive a restore.

Workers Free allows 50 outgoing requests per run and a full cut of this account needs about 80,
so the cut spreads over a few runs: custom domains first every run, then the rest in rotation
(measured in tests: all done within a few minutes). Free also allows 1,000 KV writes a day, so
the guard writes only when something changes; a quiet day writes nothing.

The restore data (domains, routes, flags, crons, queues, the real version ids) is stored in KV
before anything is cut, under keys that are only ever added to. Nothing is deleted.

An email goes to the owner on a trip and again if any step failed (Email Routing, free).

## Measured behaviour (live tests, 2026-10-22)

| Test | Result |
|---|---|
| Forced trip on a throwaway Worker with domain, workers.dev, cron, queue | all cut within a minute |
| 5,000-request flood | cut automatically 95 s after the flood started |
| Guard token replaced with a bad one | tripped after 5 failed runs |
| Runaway Durable Object alarm (every 2 s) | stopped at the swap, data kept |
| Restore | real code, secret, data, domain, cron, queue all back |
| Swap on a Worker with a Workflow and a SQLite Durable Object | accepted, 503 while off, data kept after restore |

Analytics delay: about 70 s for requests and R2, about 20 minutes for Durable Objects.

## Known limits

- **R2 S3 API keys** reach R2 without a Worker, so the guard sees that usage but cannot cut it.
  Keep no R2 API tokens, or revoke them if the guard trips.
- **Detection delay** is about 2–3 minutes for requests and R2, longer for Durable Objects.
- **The server's KV-backed `ZeroDB` class** may block the stub swap on the Free plan. The doors
  are still closed; the alert email reports the failed swap.
- After a restore, devices that looked up a detached domain may cache "not found" for up to
  30 minutes.
- Queued messages wait while paused and are delivered after a restore.

## Token

Secret `CF_API_TOKEN`, an account-owned API token with: Account Analytics Read, Workers Scripts
Edit, Queues Edit, Workers Routes Edit, Zone Read. Account tokens have their own GraphQL quota
(300 dataset reads per 5 minutes; one run uses 19).

## Commands

```bash
bun test --cwd apps/budget-guard                       # unit tests
bun apps/budget-guard/scripts/report.ts                # current usage and whether it would trip
bun apps/budget-guard/scripts/restore.ts               # put everything back after a trip
cd apps/budget-guard && npx wrangler deploy            # deploy the guard
```

From `apps/budget-guard`, with `--namespace-id 4b0c88cdf5354e52a3f9599392b83608 --remote`:

- trip by hand: `npx wrangler kv key put overrides '{"forceTrip":true}' …`
- send a test email: `npx wrangler kv key put overrides '{"testAlert":true}' …`
- prove the token on a throwaway Worker named `budget-guard-canary…`:
  `npx wrangler kv key put overrides '{"selfTestScript":"budget-guard-canary"}' …`

Overrides can only make the guard stricter; looser values are ignored. `restore.ts` clears them.

`env.test` and `canary/` exist only to prove the kill switch on real infrastructure against a
throwaway Worker. Delete both deployed copies after a test.
