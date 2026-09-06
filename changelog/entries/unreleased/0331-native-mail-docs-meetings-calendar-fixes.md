---
id: 0331
title: "Fix native mail, document saves, meeting search and calendar edits"
status: unreleased
category: Fixed
tags: [ios, macos, mail, docs, meetings, calendar]
---

iOS draft sending now checks the server's success flag. Undo-send queue failures
can return HTTP 200 with success false; these now throw so the compose card keeps
the draft and shows the error. macOS attachment compose sends no longer pass a
local UUID as a provider draft ID. They pass it as clientSendId for retries within
the same compose session. Backend completed-send markers still determine whether
a retry is acknowledged; this does not guarantee exactly-once delivery or cover
relaunches.

iOS meeting search stays mounted when results are empty. A no-results message and
clear action replace the misleading calendar-sync prompt. Document title saves
queue a revert behind an earlier pending write. Both native Docs services release
their workspace-creation flag after failure, allowing another attempt.

macOS Apple calendar events retain their calendar, folder and write permission
through the unified event conversion. The All-day switch now reaches EventKit.
Loading an existing multi-day event preserves its date range. The form blocks
end dates before start and keeps the inclusive UI date to exclusive EventKit date
conversion based on calendar days.

Validation: independent plan and code review, call-site inspection, and scoped
git diff whitespace checks. Regression scenarios are recorded in
FEATURE_TEST_PLAN.md. Tests, lint, builds and native device runs were not run under
the owner's shared-machine policy. No push or deployment was performed.
