---
id: 0358
title: "Cloudflare cost firewall: $25 monthly target with staged, targeted shutdown"
status: unreleased
category: Added
release_date: 2026-10-24
tags: [infra, cloudflare, security]
files: [apps/budget-guard, apps/server/wrangler.jsonc]
---

The account moved to Workers Paid on 2026-10-24. The budget guard now estimates the whole bill
(the $5 fee plus overage this billing period), projects it an hour ahead and to period end, and
splits it by service and by Worker through an inventory of every Worker's bindings. It runs
every 5 minutes.

Stages at $10, $15, $18, $20, $22 and $25 cut by priority (games first, Todus and Weblab last,
the guard never), with traffic cuts before the last-resort code swap. Per-service budgets and a
baseline-based anomaly check cut the Worker that drives a cost first, whatever its priority.
Cuts need two agreeing readings unless cost grows by $1 an hour or more. Monitoring failures
still never cut anything. Enforcement and the code swap are implemented and tested but off
until the owner approves them; until then the guard emails what it would do.

Restore is owner-only, by priority with health checks, records an approval so the same stage
does not cut again, and keeps newer deploys. Restore data is read back before every cut and
also kept as versioned copies and in the alert email. A watchdog on the owner's Mac checks the
guard's heartbeat and the estimate independently and sends macOS notifications.

Also live: production queue consumers capped at 3 retries, 30 s retry delay and 10 concurrent;
native CPU and subrequest limits on air-hockey, chess, ludvig-games, mind-games and
table-tennis. The server's 10 s CPU cap is in config for its next deploy. The `sajt-status`
Worker was deleted on request. Fixed on the way: a log-events estimate ten times too high,
alert flapping around 50%, state wiped by a failed KV read, and restore data that could record
a stub as real code (review findings on 0357).

Live test, 2026-10-24, on a throwaway canary Worker only (a scoped test copy of the guard with a
faked bill): $15.50 paused its cron and queue, $18.50 detached its domain and workers.dev
link, $25.50 swapped in the stub, and the owner-style restore brought everything back with no
re-cut afterwards. Other Workers were untouched. Cost: a few hundred requests, well under
$0.01. The test found and fixed three bugs: confirmation clocks were not saved between runs,
the enforcement lock was never released (blocking the next 10 minutes), and the domain detach
failed on an empty API response. The security review's two points are fixed: a test copy
without a scope refuses to act, and traffic alone only pauses an important app's background
jobs. 95 tests pass.

Owner approved enforcement including the code swap in chat on 2026-10-24; deployed as version
df2587f2. Its first enforcing run read $5.00, cut nothing, and todus.app, api.todus.app,
skills and games all answered 200.
