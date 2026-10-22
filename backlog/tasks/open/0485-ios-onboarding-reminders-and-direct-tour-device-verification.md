---
id: 0485
title: "Verify iOS Reminders confirmation and direct tour on an available simulator"
status: open
priority: P2
tags: [ios, onboarding, verification]
files: [apps/ios/Todus/Todus/App/WelcomeTourView.swift, apps/ios/Todus/Todus/Features/Settings/RemindersSetupView.swift]
created: 2026-10-22
source: "Owner-requested onboarding polish, changelog 0349"
---

Simulator interaction remains unchecked. The guarded shared Xcode build compiled both changed views successfully on 2026-10-22 (`/tmp/todus-login-0348-check.log`, TEST SUCCEEDED). Scoped read-only review and agent-ops checks passed. Two bounded attempts to open the simulator failed with DEVICE_IN_USE because an active 8pixel session holds its lease. Do not close or take over that peer session.

- [ ] On a fresh onboarding journey, tap Connect Apple Reminders. Confirm progress and disabled Connect/Skip while the permission/import request is pending.
- [ ] Deny access. Confirm the page stays open with the permission message and retry/skip available.
- [ ] Grant access. Confirm Connected appears and the page stays open until Continue is tapped. Continue must advance exactly once.
- [ ] Complete or skip the notifications step. Confirm the first tour card appears directly without the 30-second-tour question. Check Next, final Get started, and Skip.

Reuse an available simulator through the device connector. The login-flow agent owns the next incremental build and cleanup of `/tmp/todus-login-0348`; coordinate before using that directory. No live-service sign-in or production change is needed for the guest onboarding journey.
