---
id: 0489
title: Redeploy 18 Workers from source so they get native CPU and subrequest limits
status: open
priority: P2
tags: [infra, cloudflare, cost]
files:
  - apps/budget-guard/src/policy.ts
  - apps/budget-guard/scripts/apply-limits.ts
  - apps/server/wrangler.jsonc
created: 2026-10-24
source: Cost firewall work, 2026-10-24
---

The 2026-10-23 guard trip left a stub as the newest uploaded version of 18 Workers, so
Cloudflare refuses settings edits (error 10214) and `apply-limits.ts` cannot set `limits`.
They run with the default 30 s CPU limit.

Locked: bolt, color-clash, gravity-arena, hangd, hoop-rush, little-links, ludo, ox, ritkaos,
salvo, skills-ludvighedin, todus, todus-production, todus-server-v1,
todus-server-v1-production, todus-server-v1-staging, weblab-publisher, zero.

- Games live in `~/Programming/personal/games/<name>`; add
  `"limits": { "cpu_ms": 1000, "subrequests": 100 }` (priority 2: 200) and deploy from a clean
  tree, or deploy as-is and run `bun apps/budget-guard/scripts/apply-limits.ts --apply`.
- `apps/server/wrangler.jsonc` production already has `cpu_ms: 10000` and queue caps; the next
  normal server deploy applies them.
- Done when `bun apps/budget-guard/scripts/report.ts` lists no Worker under "no CPU limit"
  except unregistered ones.
