---
id: 0350
title: 'Recover iOS notification digests from AI provider failures'
status: unreleased
category: Fixed
tags: [ios, notifications, ai]
---

The notification sheet now uses the shared authenticated API client, including
silent session refresh. A provider HTTP 502 tries each already configured cloud
alternative once instead of failing immediately on the primary model. Other HTTP
failures stop, and exhausted alternatives retain the error and Try Again action.

Digest requests disable generative UI instructions to preserve the requested JSON
array. Malformed or tool-only responses no longer appear as an empty notification
list. Focused tests cover provider recovery, exhausted alternatives, non-retryable
errors and valid versus invalid digest content.

Verification: diff whitespace checks passed. The installed agent-heavy-run guard
rejected the focused Xcode test command as a repo-wide check before Xcode launched.
The guarded docs check was also blocked by an occupied scheduler. Read-only
review found no actionable issues. Tests, simulator behavior and the original live
upstream failure remain unverified.
No deployment or TestFlight upload was performed.
