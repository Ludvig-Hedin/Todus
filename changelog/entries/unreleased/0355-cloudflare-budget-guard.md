---
id: 0355
title: 'Cloudflare budget guard: everything switches off before the account can cost money'
status: unreleased
category: Added
tags: [infra, cloudflare, server]
---

The owner wants a hard cost cap on Cloudflare (at most 100 SEK a month, ideally nothing), and
Cloudflare only offers email alerts. `apps/budget-guard` is a cron Worker that reads the whole
account's usage every minute and, before any meter can bill, closes every way into every other
Worker (custom domains, routes, workers.dev, crons, queues) and swaps their code for a stub that
keeps all data. It emails the owner and stays off until `scripts/restore.ts` puts everything
back. The server's production env no longer has a workers.dev address.

Evidence: 39 unit tests pass. Live tests on throwaway Workers on the real account: forced trip,
a 5,000-request flood cut 95 s after it started, a bad token tripping after 5 runs, a runaway
Durable Object alarm stopped by the stub with its data kept, and full restores. Live tests also
found bugs that unit tests missed, all fixed. On 2026-10-23 the guard went live with the owner's
token and a self-test cut a canary Worker with no errors; the server was then deployed.
