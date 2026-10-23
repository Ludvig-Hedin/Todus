---
id: 0357
title: "Budget guard only monitors; production restored after a false shutdown"
status: unreleased
category: Fixed
release_date: 2026-10-24
tags: [infra, cloudflare, security]
files: [apps/budget-guard]
---

On 2026-10-23 at 18:06 UTC the Cloudflare budget guard tripped on a Durable Objects request
burst from two games. On Workers Free that usage cannot bill, but the guard still detached
every domain and swapped the code of all 23 other Workers for a 503 stub, taking down
todus.app, api.todus.app, Weblab sites, the status page and the games for about 5½ hours.
While tripped it rewrote restore data every minute, which used 686 of the 1,000 free daily KV
writes and caused Cloudflare's 50% KV warning.

The owner approved restoring everything; it was restored at 23:30 UTC from the saved data,
keeping one Worker that had been redeployed meanwhile. status.snabbsajt.com could not be
re-attached because its zone is no longer on the account (user-task 0016).

The guard is rebuilt as two phases. Monitoring grades usage against the real plan (daily
Free allowances that only fail, versus R2, which bills), emails deduplicated alerts at 50, 75
and 90%, projects daily usage, and on any read failure only marks itself degraded, backs off
and warns. It never changes the account. Enforcement is off, needs a confirmed reading of a
meter that bills, acts only on an explicit allowlist that is empty, refuses protected
Workers, stores and verifies restore data before every cut, and keeps the code swap behind a
separate switch. It now runs every 15 minutes using real timestamps, and writes KV about 30
times a day instead of on every run.

Verified: 63 local tests (all failure modes, protection, confirmation, locking, partial
failure, restore), a live dry run, and deployment of version e8eca607 with the 15-minute
cron and the existing token kept.
