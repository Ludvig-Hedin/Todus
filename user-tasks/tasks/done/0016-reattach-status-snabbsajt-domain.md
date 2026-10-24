---
id: 0016
title: "Re-attach status.snabbsajt.com to the sajt-status Worker"
status: done
priority: P2
area: infra
source: "Budget guard incident restore, 2026-10-23"
created: 2026-10-24
---

The old budget guard detached the custom domain `status.snabbsajt.com` from the `sajt-status`
Worker on 2026-10-23. The restore could not put it back: Cloudflare answers "The zone
status.snabbsajt.com does not exist on your account" (saved zone id
`76e01791871c1eb77d97f23bc6b4bc87` is gone). The Worker itself, its workers.dev link and its
`*/2 * * * *` cron are restored.

- [ ] Find where the `snabbsajt.com` zone lives now (another Cloudflare account, or removed).
- [ ] In that account, Workers & Pages → `sajt-status` → Settings → Domains → add
      `status.snabbsajt.com`, or tell an agent which account to use.
- [ ] Open https://status.snabbsajt.com and confirm the status page loads (currently 404).

2026-10-24: closed without re-attaching. The owner asked to remove the status app; it is no
longer needed. The `sajt-status` Worker was deleted through the Cloudflare API (DELETE returned
200, a later settings read returned 404). Its KV namespace `STATUS_KV` is kept; its D1 database
was already gone (404). Cloudflare only served the stub as its code, so the real code could not
be backed up; config and bindings (secrets redacted) are in
`~/Programming/personal/mail-cf-backups/sajt-status-2026-10-24/`.
