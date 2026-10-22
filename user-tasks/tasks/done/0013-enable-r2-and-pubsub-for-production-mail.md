---
id: 0013
title: 'Enable R2 and a Pub/Sub service account so the mail server can deploy and push'
status: done
priority: P0
area: infra
source: 'Server deploy attempt, 2026-10-22 (commit 9731490c)'
created: 2026-10-22
---

- [x] Cloudflare account `7e953f5245e669d7d7045be1b97ea295`: enable R2 Object Storage
      in the dashboard (R2 → enable / add billing). The production deploy is rejected with
      `R2 binding error for bucket 'threads': Please enable R2 through the Cloudflare
      Dashboard. [code: 10136]`, and `wrangler r2 bucket list` returns code 10042. Confirm
      the `threads` bucket exists afterwards. Mail bodies are stored there.
- [ ] ~~For instant new mail:~~ Dropped by owner decision, 2026-10-22: Google Cloud has no hard
      spending cap, so no Pub/Sub. New mail arrives when the apps fetch it. Original step:
      For instant new mail: create a Google Cloud service account with Pub/Sub admin
      rights in the project that owns the Gmail OAuth client, download its JSON key, and
      run `npx wrangler secret put GOOGLE_S_ACCOUNT --env production` in `apps/server`
      (paste the JSON). Production has no `GOOGLE_S_ACCOUNT`, so Gmail watches and
      Pub/Sub subscriptions have never been created there.

After both, the agent deploys commit `9731490c` or later, flips production
`DISABLE_WORKFLOWS` to `"false"` and checks that a test mail arrives within seconds.
Last production deploy: 2026-07-24 (version `9b26f4b8-9311-4e3b-a2f8-b3a236fa18ba`).

2026-10-22: R2 is enabled (`wrangler r2 bucket list` returns `threads`, `todus-releases`,
`zero-email`; `threads` holds 5.3 GB of old cache). Owner decision the same day: no paid
Cloudflare or Google service without a hard cap. The server deploy now waits for the budget
guard (user task 0015).

2026-10-23: done. With the budget guard live, the agent deployed the server from a clean
worktree of commit 185e0a18 (`wrangler deploy --env production`, version 3cb3e372). `/health`
returns 200, signed-out tRPC returns 401, and the old workers.dev address returns 404.
`DISABLE_WORKFLOWS` stays `"true"` because there is no Pub/Sub. A signed-in check in the apps is
still the owner's.
