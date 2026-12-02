# Cloudflare budget guard and cost firewall

A cron Worker (`todus-budget-guard`, every 5 minutes) that estimates the whole Cloudflare
account's bill, finds what drives it, and cuts it before it gets expensive. A second watchdog
runs on the owner's Mac, outside Cloudflare.

**Owner decisions, 2026-10-24**

- Workers Paid ($5/month) bought on 2026-10-24. Target: at most **$25 per billing month in
  total**, including the $5. Financial safety comes before availability.
- A monitoring failure must never cause a shutdown. Missing data is never zero.
- `sajt-status` (status.snabbsajt.com) was deleted on request; it was no longer needed.

**Email only on a real problem** (owner decisions 2026-11-28 and 2026-12-02). Usage of an
included amount is emailed once at each step: 60%, 70%, 80%, 90% and 100%. After 100% that meter
sends nothing more until it falls back under 40% (a new day or billing period). A jump over
several steps sends one email. "Back to normal" is never emailed, and unclassified Workers are
logged only. Cost stages, cuts and the guard's own outages still email.

**Hard stop at 100%** (owner decision 2026-12-02). When a billable included amount is used up
(actual usage, never a projection), the Workers that use that service are cut to `ingress`
(traffic and background work off) after a second reading about 5 minutes later, whatever their
priority. Recent users of the service are cut; for stored data with no recent use, every Worker
bound to it. If it still drives cost after 2 hours, the cut escalates to `stub`. The guard is
never cut. To run above 100% anyway, restore with `scripts/restore.ts`, which exempts the
Workers for 6 hours. Example: R2 storage over 10 GB cuts `todus-server-v1-production` (the mail
server, bucket `threads`).

**This is not a guarantee.** Cloudflare offers no hard spending cap (budget alerts are
informational only). Every dollar figure here is an *estimate* from usage analytics: the billing
API is not readable with the available token. See "What can still go over $25".

## Layers

| Layer | What | Where | State |
|---|---|---|---|
| 1. Runaway limits | Native `cpu_ms` and `subrequests` per Worker (`policy.ts` `LIMITS_BY_PRIORITY`) | `scripts/apply-limits.ts` | Applied to 5 Workers; the other 18 refuse settings edits until their next deploy (see below) |
| 1. Runaway limits | Queue consumers: max 3 retries, 30 s retry delay, max 10 concurrent | Cloudflare API + `apps/server/wrangler.jsonc` | Live on all 3 production queues |
| 1. Runaway limits | Server CPU cap 10 s (observed max 433 ms) | `apps/server/wrangler.jsonc` | In config; takes effect at the next server deploy |
| 1. Runaway limits | AI provider spend guard in the server (`AISpendGuard`) | `apps/server` | Existing |
| 2. Service budgets | Overage budget per service (USD per period, `firewall.ts`) | guard | Live, cuts the driving Worker |
| 3. Anomalies | Worker requests ≥ 50,000/h and ≥ 20× its 14-day baseline, with ≥ $2 projected | guard | Live, alert only |
| 4. Dollar stages | $10 / $15 / $18 / $20 / $22 / $25, plus one-hour projection | guard | Live, cuts on |
| 5. Emergency shutdown | Background → traffic → code swap, by priority | guard | **ON** (owner approved 2026-10-24, code swap included) |
| Independent watchdog | Mac launchd job; heartbeat check, own estimate, macOS notifications | `scripts/watchdog.ts` | Installed, notify only |

### Service budgets (overage above included amounts, per period)

workers $4, durable_objects $4, r2 $3, kv $2, d1 $2, ai $2, queues $1, workflows $1,
vectorize $0.50, browser $0.50, containers $0. Total $20 on top of the $5 fee.
Override with the `SERVICE_BUDGETS` var (JSON); raising one needs the owner.

## Dollar stages

The estimate is the $5 fee plus overage so far this billing period (24th to 24th, UTC).
A stage acts once two readings at least 4 minutes apart agree. If cost grows by **$1 or more
an hour**, it acts on the first reading, at the stage it would reach within the hour.

| Estimate | Stage | Cuts |
|---|---|---|
| $10 | warning | email only |
| $15 | restrict | priority 1–2: crons and queues paused |
| $18 | stop non-essential | priority 1–2: also domains, routes, workers.dev |
| $20 | emergency | priority 1–2: code swap; priority 3: crons and queues paused |
| $22 | comprehensive | priority 3: also domains, routes, workers.dev |
| $25 | ceiling | priority 3: code swap. Everything controllable is stopped |

**Targeted first.** When a service passes its budget (or grows ≥ $1/h), the Workers driving at
least 20% of it are cut regardless of priority: priority 1–2 lose traffic at once, priority 3
first loses crons and queues. A cut that has held 2 hours while the Worker still drives the
cost escalates one step (background → traffic → code swap).

The code swap (`stub.ts`) is the only way to stop Durable Object alarms, open WebSockets and
Workflow runs. It needs `ENFORCEMENT_STUB` "on" as a separate approval. A queue consumer is
swapped only after its queues are paused, so messages are not used up by retries.

## Priorities (`src/policy.ts`)

1. Games and experiments: air-hockey, bolt, chess, color-clash, gravity-arena, hangd,
   hoop-rush, ludo, mind-games, ox, ritkaos, salvo, table-tennis, zero, and
   8pixel-status-storage-review (the rehearsal copy from the 2026-11-14 status data migration;
   nothing in production calls it).
2. Non-essential: ludvig-games, little-links, skills-ludvighedin.
3. Important: todus, todus-production, todus-server-v1, todus-server-v1-production,
   todus-server-v1-staging, weblab-publisher, 8pixel-status-storage (live data store of
   status.8pixel.app), 8pixel-status-scheduler (that page's timer), runport-mail (Runport's
   outgoing mail).
4. The guard (`todus-budget-guard`, `todus-budget-guard-test`). Never cut.

Classified 2026-11-15 from what each Worker does (source, bindings and callers), with the reason
next to each entry in `policy.ts`. A cut never deletes data: the code swap keeps every Durable
Object class, so the status store's SQLite data survives and restore redeploys the real code.

**Unclassified Workers** count as priority 1, the cost-safe choice (owner decision 2026-10-24).
That is never silent:

- the inventory marks them `registered: false` and every run logs `unclassified-workers`. They are
  no longer emailed (owner decision 2026-11-28: no email when nothing is wrong); run
  `check-policy.ts` below to see them;
- planned-cut and after-cut emails label them "unclassified: default priority 1";
- a Worker deployed after the daily inventory is picked up within about an hour: when usage
  analytics (already fetched each run) shows a script the inventory has never seen, the
  inventory is rebuilt early, at most hourly. Names that turn out not to be Workers (Pages
  Functions, deleted Workers) are remembered and never trigger another rebuild;
- the priorities in a cached inventory are re-read from `policy.ts` on every run, so a deployed
  classification applies at once, not at the next daily rebuild.

Check coverage by hand (read-only, one list call; exits 1 on an unclassified Worker):

```bash
bun apps/budget-guard/scripts/check-policy.ts                  # needs a Wrangler login or CF_API_TOKEN
bun apps/budget-guard/scripts/check-policy.ts --write-fixture  # also refresh test/fixtures/account-workers.json
```

`test/policy.test.ts` fails when a Worker in that snapshot is unclassified or a policy entry has
left the account, and simulates every dollar stage on the real account list.

## Monitoring health is separate

When usage cannot be read (API error, 429, timeout, network, malformed or missing data, bad
numbers, rows without numbers, stale analytics, corrupt KV state) the guard retries with backoff
and jitter, marks itself degraded, emails **URGENT** after 30 minutes and on recovery, and cuts
nothing. The native CPU and queue limits keep working regardless.

## Notifications

- Email (Email Routing) before a confirmed stage acts, and after every run that cut something.
  The after-email includes the full restore record as a backup copy.
- Stage, offender and anomaly notices are deduplicated per period / day; included-amount
  alerts once per step (60/70/80/90/100%) per meter, none after 100%, reset under 40%.
- The watchdog adds macOS notifications from outside Cloudflare.

## Restore (owner only)

```bash
bun apps/budget-guard/scripts/restore.ts --yes                 # all, priority 3 first, health-checked
bun apps/budget-guard/scripts/restore.ts --yes --only chess,ox # just these
```

It records an approval first: this period, only a **higher** stage acts again, and restored
Workers are exempt from targeted cuts for 6 hours. Then it restores in priority order (3, 2, 1),
checks each group's domain answers below HTTP 500, and stops at the first unhealthy group.
Code is redeployed only where every live version is the stub; newer deploys are kept.
Nothing is restored automatically, not even at the next billing period.

Restore data: `enforcement/saved` (merged, read back before every cut) plus a versioned copy
under `enforcement/saved-history/<time>` and a copy in the after-cut email. Restored records are
archived under `archive/`, never deleted. Local backups: `~/Programming/personal/mail-cf-backups/`.

## Commands

```bash
bun test --cwd=apps/budget-guard ./test/*.test.ts      # 114 tests, mocks only
bun apps/budget-guard/scripts/report.ts               # estimate, drivers, inventory, enforcement
bun apps/budget-guard/scripts/check-policy.ts         # every Worker classified? (read-only)
bun apps/budget-guard/scripts/apply-limits.ts --apply # native limits where Cloudflare allows
bun apps/budget-guard/scripts/watchdog.ts             # one watchdog check
apps/budget-guard/scripts/install-watchdog.sh         # (re)install the launchd job
cd apps/budget-guard && npx wrangler deploy --env=""  # deploy the guard
```

Enforcement and the code swap are on (owner approval in chat, 2026-10-24). To pause them, set
`ENFORCEMENT` (or only `ENFORCEMENT_STUB`) to `"off"` in `wrangler.jsonc` and deploy.

`env.test` plus `canary/` prove the whole chain on the throwaway `budget-guard-canary` Worker:
`SCOPE_ONLY` limits every cut to it, and `overrides.forceUsd` (honoured only there) fakes a bill.
Delete both after a test.

## What can still go over $25

- **Detection lag.** The guard runs every 5 minutes on analytics that lag 1–20 minutes. A flood
  of 100,000 requests a second costs about $110 an hour in requests alone, so tens of dollars can
  accrue before a cut lands. Only a native zone rate-limit rule or Cloudflare's own DDoS
  mitigation acts faster.
- **18 Workers refuse settings edits** because the 2026-10-23 stub is their newest uploaded
  version. They run with Cloudflare's default 30 s CPU limit until redeployed from source.
- **R2 S3 API and dashboard access** bypass Workers; no Worker cut stops them. Storage keeps
  billing while data exists (now about 5.3 GB of the 10 GB included).
- **Durable Object alarms, WebSockets and Workflows** keep running after a traffic cut unless
  the code swap is approved.
- **Workers Logs** has no analytics dataset; the estimate assumes one event per request.
  Pricing changes on 2026-12-01.
- **Fixed items outside usage**: VAT, currency conversion, domain renewals, any other
  subscription added later.
- **The token** lacks billing, audit-log and notification scopes, so Cloudflare's own billed
  total and budget alerts cannot be read or configured automatically.

## Token

Secret `CF_API_TOKEN`: Account Analytics Read, Workers Scripts Edit, Queues Edit, Workers
Routes Edit, Zone Read. The watchdog uses the Mac's Wrangler login.
