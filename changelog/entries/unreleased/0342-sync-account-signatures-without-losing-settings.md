---
id: 0342
title: 'Sync account signatures and protect saved mail settings'
status: unreleased
category: Added
tags: [web, mail, settings]
---

Signatures can be saved per owned mailbox and read on other web devices. Existing
browser-only signatures remain active until a server value replaces them. An explicit
empty server value turns off the personal signature. Import and Save are explicit.
Failed saves and background reads keep edited signature text.

Compose waits for fresh settings and verified mailbox ownership before using a
signature. A visible retry or Signature off action avoids silent use of stale values.

Dedicated signature and saved-view writes update only their own stored fields.
Generic settings writes preserve the latest database values for both, so an older tab
cannot erase them when saving another preference. No new table or migration is needed.

Source review and fake-provider browser checks are recorded in the replacement audit.
No tests, build, SQL execution or real send ran. Live acceptance is still required.
