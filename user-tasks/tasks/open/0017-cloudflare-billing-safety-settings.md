---
id: 0017
title: "Set Cloudflare's own billing alert, a rate-limit rule and a restricted watchdog token"
status: open
priority: P1
area: infra
source: "Cost firewall, 2026-10-24 (apps/budget-guard/README.md)"
created: 2026-10-24
---

The budget guard estimates the bill from usage analytics. The agent's token cannot read billing
data, edit notifications or WAF rules, so these three need the dashboard.

- [ ] Budget alert: dash.cloudflare.com → Manage Account → Billing → Budget alerts → add alerts
      at **$10** and **$20** to ludvighedin15@gmail.com. It is Cloudflare's own billed figure, a
      check on the guard's estimate. It never pauses anything.
- [ ] Rate limiting (free plan: one rule per zone): for `todus.app` and `ludvighedin.com`,
      Security → WAF → Rate limiting rules → "same IP over 300 requests in 10 seconds → Block
      for 10 seconds". This stops a single-source flood before Workers bill for it.
- [ ] Optional: create an account API token with only Account Analytics Read, Workers KV
      Storage Read and Workers Scripts Read, and tell an agent to give it to the Mac watchdog
      instead of the Wrangler login.
