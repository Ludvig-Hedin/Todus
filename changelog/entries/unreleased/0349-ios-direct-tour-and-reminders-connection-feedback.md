---
id: 0349
title: "iOS opens the tour directly and confirms Reminders connection"
status: unreleased
category: Changed
tags: [ios, onboarding]
---

The three-page product tour opens directly after setup, without asking whether to show it. Skip remains available on every page.

Connecting Apple Reminders stays on the setup page and shows a connected confirmation with Continue. The page no longer advances automatically. Connect and Skip are disabled during the connection attempt, and denied permission keeps the existing retry and skip options. The confirmation reports access and enabled sync, without claiming that every reminder has finished syncing.

Validation: both views compiled in the guarded shared simulator build, scoped code review found no issues, and agent-ops checks passed. Simulator interaction was blocked by another project's active device lease; the remaining checks are tracked in [backlog 0485](../../../backlog/tasks/open/0485-ios-onboarding-reminders-and-direct-tour-device-verification.md).
