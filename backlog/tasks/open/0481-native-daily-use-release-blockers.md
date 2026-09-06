---
id: 0481
title: "Close native daily-use mail release blockers"
status: open
priority: P1
tags: [ios, macos, mail, readiness]
files: []
created: 2026-09-06
source: "Native readiness and Notion Mail comparison"
---

Source audit: [native readiness](../../../docs/audits/native-readiness-notion-mail-2026-09-06.md).
This is open code work, not a readiness pass. Prioritize account correctness and
alerts before extra features. Account-chip item 0053 remains relevant.

- [ ] P0: Route native mailbox list/detail/actions/send by owned connection ID;
      scope caches and compose state to it. A From string must not choose identity.
- [ ] P0: Deliver background new-mail alerts with account/thread deep links.
- [ ] P1: Add draft listing/reopen and cross-device recovery, including seeded
      drafts and owned attachment bytes. Keep failed saves visible.
- [ ] P1: Preserve original attachments on forward; show failed downloads.
- [ ] P1: Expose native schedule, undo and true mail snooze with pending state.
- [ ] P1: Implement owner-confirmed gaps in snippets, custom views, labeling rules
      and calendar booking. Do not assume all are needed for the first pilot.
- [ ] P2: Correct assistant attach_to_draft success without actual attachment,
      notification target loss and fixed calendar text sizes.
- [ ] P2: Reclaim orphan attachment files only after a reference/ownership scan;
      compose dismissal must not delete files owned by other drafts or tasks.

Validation must include current native build/device evidence recorded in the
linked audit acceptance list. Code inspection alone cannot close this item.
