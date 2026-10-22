---
id: 0356
title: Match iOS sheet headers and allow short sheets to dismiss with a pull
status: unreleased
category: Fixed
tags: [ios, design]
---

- Shared sheet navigation headers use the sheet background.
- Short sheet content no longer forces vertical bounce, leaving downward pans available for native dismissal.
- EventKit details from Calendar, Home and assistant cards add 16pt above the event title. The header now uses the native system background to match the EventKit body.

Static review and diff checks passed. Guarded iOS Simulator Debug build succeeded on 2026-10-23 (arm64 and x86_64). The built app was installed, but visual and gesture checks remain blocked because the only simulator is held by another agent session. The heavy lane was handed to the prepared 8pixel native owner after build completion. Build output at `/tmp/todus-local-ios-build` is retained for the pending screen check and under the owner instruction to preserve caches; Codex sheets owns the cleanup retry once verification and that hold are resolved.

2026-10-23 simulator check: Home → Vintertid börjar → Event Details opened successfully. Added title spacing was visible. The first build still showed a darker body than the header, and a downward swipe from the empty body did not dismiss the sheet. Screenshot: `/tmp/todus-sheet-event-after.png`. Header source was corrected to the native system background after that observation; this correction is not built or verified yet. EventKit content is rendered across a remote view boundary, so its scroll behavior still requires investigation. Audit was returned to the native owner with Todus terminated and sessions empty.
