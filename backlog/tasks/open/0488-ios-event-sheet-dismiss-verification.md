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

2026-10-23 checkpoint: final guarded arm64/x86_64 simulator build passed. Event header/body fills and title spacing were verified in dark and light appearances after switching the native header to systemGroupedBackground. A 700ms downward pan from short Notifications content dismissed that SwiftUI sheet.

Remaining: native EventKit content did not dismiss from a 700ms body pan, while a header pan did. Runtime inspection found only an extension-hosted view tree, no local UIScrollView, and nil contentScrollView(for: .top). Local bounce settings cannot control the remote content. Temporary diagnostics were removed before the final build. Do not report body dismissal as fixed.

Awaiting owner product choice: build event details as a Todus sheet while preserving calendar editing, or retain the native EventKit screen and header-only drag. Ask before replacing the system event UI. Preserve event options, editing and long-content scrolling in any approved replacement.

Audit/runtime window returned directly to native owner 2586075f-3515-4e7a-b30e-6c8ca203933d. Todus stopped, sessions empty, appearance restored to dark. Preserve source/caches under the owner hold. Codex sheets owns cleanup of /tmp/todus-local-ios-build after the hold is released.
