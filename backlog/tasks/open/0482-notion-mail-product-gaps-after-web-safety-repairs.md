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

Notion's historical relabel preview, correction learning, arbitrary custom views,
availability insertion, booking links, named slash snippets and Notion-context import
remain distinct missing features. Device-local signatures, default-account Drafts,
native bookmark account handling and limited alias RSVP need clear product expectations.

## Fix shape

Keep current additive label semantics. Build historical preview on representative
messages before any bulk label write. Save a bounded account-owned job with progress,
errors and cancellation for approved historical processing. Do not turn uncertain AI
classifications into silent Inbox removal.

Saved category presets currently express labels, not arbitrary query/group/sort views.
Reuse the category/navigation model before adding another parallel view system.

Delivery metadata and recoverable payloads currently retain state without a cleanup
policy. Keep duplicate/cancel guards beyond queue replay and scheduled-send retention;
define archival cleanup without deleting uncertain unsent mail. Existing native voice
and bookmark readers do not yet carry web account identities.

The full comparison and separate live-provider acceptance requirements are in the
source audit. These open items do not mean the repaired provider paths were live-tested.
