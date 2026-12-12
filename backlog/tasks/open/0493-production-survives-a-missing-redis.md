---
id: 0493
title: Production should survive a missing Redis, and warn about email
status: open
priority: P1
tags: [server, infra, auth]
files:
  - apps/server/src/trpc/trpc.ts
  - apps/server/src/lib/auth.ts
  - apps/server/src/lib/services.ts
created: 2026-12-12
source: Release check of the marketing site (changelog 0361)
---

Upstash deletes a free database after 14 days without traffic. When that happened every
rate-limited procedure (`settings`, `connections`, `labels`, `contact`, and more) answered 500 with
`error code: 1016`, and nobody was told. Nothing in the code prevents it from happening again.

- Let `createRateLimiterMiddleware` continue and log when Redis cannot be reached, or move the
  limits to Cloudflare's own rate-limit binding. Keep `contact` closed or capped another way, since
  it sends email. Needs a separate reviewer.
- Check what Better Auth does when `secondaryStorage` is down. `storeSessionInDatabase` is not set.
- Add a small scheduled call that touches Redis and reports when Redis or Resend fails.
- Resend shows one record for todus.app as pending: CNAME `rsend` to `send.forge.rmta.net`. Email is
  delivered without it. Add it in Cloudflare DNS (unproxied); the local Wrangler login has no DNS access.
- todus.app has no DMARC record.
