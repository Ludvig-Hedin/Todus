---
id: 0356
title: Match iOS sheet headers and allow short sheets to dismiss with a pull
status: unreleased
category: Fixed
tags: [ios, design]
---

- Shared sheet navigation headers use the sheet background.
- Short SwiftUI sheet content bounces only when it needs scrolling.
- EventKit details from Calendar, Home and assistant cards add 16pt above the event title. Their header uses systemGroupedBackground to match the native event body in light and dark appearances.

Local verification, 2026-10-23: guarded iOS Simulator Debug build succeeded for arm64 and x86_64. Home → Vintertid börjar → Event Details showed matching header/body fills in light and dark modes, plus the added title spacing. A 700ms downward pan from the short Notifications sheet content dismissed it back to Home.

Remaining: the same pan from the native EventKit body did not dismiss it; the header pan did. Runtime inspection confirmed a remote extension view, no local UIScrollView, and nil contentScrollView(for: .top). No private API is used. Replacing the native detail screen with a Todus sheet awaits an owner decision in T3 thread f7212c9a-ccbc-46a9-a0dd-f3e2ead9f6f8; see backlog 0488. Temporary diagnostics were removed before the final successful build.

Evidence: /tmp/todus-sheet-final-dark.png and /tmp/todus-sheet-final-light.png. Audit was returned to native owner 2586075f-3515-4e7a-b30e-6c8ca203933d with Todus terminated, sessions empty and dark appearance restored. Source and /tmp/todus-local-ios-build remain preserved under the explicit owner cache hold; Codex sheets owns the cleanup retry after that hold is released.
