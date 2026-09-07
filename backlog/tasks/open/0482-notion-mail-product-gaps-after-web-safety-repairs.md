---
id: 0482
title: 'Close remaining Notion Mail view, learning and scheduling gaps'
status: open
priority: P1
tags: [web, mail, calendar, ai]
files:
  [
    apps/web/components/labels/auto-label-dialog.tsx,
    apps/server/src/thread-workflow-utils/workflow-functions.ts,
    apps/web/components/calendar/event-edit-dialog.tsx,
  ]
created: 2026-09-06
source: docs/audits/notion-mail-replacement-2026-09-06.md
---

Generalized correction learning, arbitrary custom properties/sort, public booking
links, named slash snippets and Notion-context import
remain distinct missing features. Default-account Drafts,
native bookmark account handling and limited alias RSVP need clear product expectations.

## Fix shape

The reviewed past-mail batch is implemented with a 20-thread limit, stored rules and
results, explicit approval, pause/resume and retry. It needs an open panel. Broader
background mailbox processing remains outside this bounded implementation. Keep
uncertain classifications visible; do not use them for silent Inbox removal.

Owned saved views now store exact query, folder, labels and Threads/People display.
Arbitrary custom properties and sort models are still absent. Calendar availability
insertion is implemented; public booking links are still absent.

Delivery metadata and recoverable payloads currently retain state without a cleanup
policy. Keep duplicate/cancel guards beyond queue replay and scheduled-send retention;
define archival cleanup without deleting uncertain unsent mail. Existing native voice
and bookmark readers do not yet carry web account identities.

Web account signatures now sync through protected settings writes. Alias-specific and
rich HTML signatures remain separate gaps. Manual Todus label removals are preserved
for the same thread, while generalized correction learning remains absent.

The full comparison and separate live-provider acceptance requirements are in the
source audit. These open items do not mean the repaired provider paths were live-tested.
