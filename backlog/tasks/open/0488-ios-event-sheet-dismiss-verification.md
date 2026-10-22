---
id: 0488
title: Finish iOS event sheet pull-to-dismiss and verify native header correction
status: open
priority: P2
tags: [ios, sheets, verification]
files:
  - apps/ios/Todus/Todus/Navigation/EKEventDetailSheet.swift
  - apps/ios/Todus/Todus/DesignSystem/SheetPresentationChrome.swift
created: 2026-10-23
source: Owner sheet request in T3 thread f7212c9a-ccbc-46a9-a0dd-f3e2ead9f6f8
---

The owner requested matching sheet header/body backgrounds, space above the event title and downward dismissal when content does not need scrolling.

Guarded simulator build passed before the latest header correction. On Audit, Home → Vintertid börjar → Event Details showed the added title spacing, but a swipe from (200,480) to (200,790) did not dismiss the short sheet. The system event content crossed a remote view boundary, so changing local UIScrollView bounce did not establish the requested behavior. Recheck with a deliberate slower drag and inspect the supported EventKit presentation path. Preserve event options, editing and long-content scrolling. Do not report dismissal as working until observed.

The screenshot also showed different header/body tones. The header source was corrected from AppTheme.sheetBackground to UIColor.systemBackground, matching the native body semantics. This correction still needs a guarded incremental build and dark/light screen verification. Evidence screenshot: /tmp/todus-sheet-event-after.png.

Audit and the heavy lane were returned to native owner 2586075f-3515-4e7a-b30e-6c8ca203933d. No new heavy batch until that handoff is resolved. Preserve source/caches under the owner hold. Codex sheets owns the retry and cleanup of /tmp/todus-local-ios-build after verification and release of the cache hold.
