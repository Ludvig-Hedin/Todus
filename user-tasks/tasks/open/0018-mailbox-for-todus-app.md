---
id: 0018
title: "Give todus.app a real mailbox"
status: open
priority: P2
area: infra
source: "Marketing site, 2026-12-12 (changelog 0361)"
created: 2026-12-12
---

todus.app cannot receive email: the domain has no mail (MX) records, so anything sent to
`hello@todus.app` or `founders@todus.app` is lost. The invite form is not affected, it goes
straight to your own inbox. The Mac app still shows `hello@todus.app`.

- [ ] Decide which address to use, for example `hello@todus.app`.
- [ ] Turn on Cloudflare Email Routing for todus.app and forward it to your inbox (free), or tell an
      agent to do it. Cloudflare sends you one confirmation email to click.
