---
id: 0333
title: "Harden native mail recovery, search and document saves"
status: unreleased
category: Fixed
tags: [ios, macos, mail, docs, meetings, accessibility]
---

Both native mail clients retain Reply-To and RFC reply headers. iOS guards late
autosaves and preserves attachment references. macOS sends the server attachment
schema, isolates seeded messages, and atomically stores user-scoped drafts with
file bytes. The generic saved-draft service retains its HTML body contract.

macOS search keeps server matches and query identity through refresh and paging.
Both meeting lists reject old responses; Mac retries preserve filters and honor
Reduce Motion. Mac doc title/body saves are ordered across editor reopen. iOS task
checkboxes have a 44-point target, and read-only calendar controls state their scope.

Added a native-only Notion Mail comparison and explicit daily-use blockers. Todus
is not certified ready for sole-client use. No web source or backend source was
changed by this task.

Verification: independent source review and owned diff checks. No tests, lint,
builds, device runs, live mail, push or deployment. These require the owner's
protected check workflow and test-account authorization.
