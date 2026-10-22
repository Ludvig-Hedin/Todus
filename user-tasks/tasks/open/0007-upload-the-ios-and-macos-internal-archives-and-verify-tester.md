---
id: 0007
title: "Upload the iOS and macOS internal archives and verify testers can sign in"
status: open
priority: P1
area: apps
source: "MANUAL_INPUTS_GUIDE.md §2 checklist (unchecked)"
created: 2026-07-25
---

The last three unchecked lines of the manual-inputs checklist. Apple team `XDBG7P4V96`, bundle ids `com.ludvighedin.*`.

- [x] Archive and upload the iOS build to App Store Connect
- [ ] Archive and upload the macOS build
- [ ] Confirm an internal tester can sign in and use the app on **both** platforms against the intended backend

Blocked by `0002` (server deploy) whenever the build depends on a server change.

2026-10-22: an agent archived commit 43d47c62 and uploaded iOS 1.1 (build 4) to App Store
Connect with Xcode cloud signing ("Upload succeeded"). The iOS platform component had to be
downloaded into Xcode 26.4 first. The macOS app was only exported with development signing and
installed in /Applications on the owner's Mac; it is not uploaded. The server was not deployed
(task 0013, R2 still off), so the build runs against the 2026-07-24 production server.

2026-10-23: iOS 1.1 (build 5) uploaded from commit f48c27c1 ("Upload succeeded"), the newest
commit before the unfinished AI/voice migration (d7eee58d), so it matches the deployed server.
