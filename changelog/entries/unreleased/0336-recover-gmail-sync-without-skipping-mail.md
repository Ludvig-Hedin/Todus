---
id: 0336
title: 'Recover Gmail sync without skipping mail'
status: unreleased
category: Fixed
tags: [web, mail, reliability]
---

Gmail history now reads every page before advancing the saved sync point. Failed
thread updates remain retryable. Current provider snapshots replace stale label
changes and reflect deletions only after Gmail confirms a missing thread.

Expired history starts a resumable rebuild. It keeps existing cached mail, reads
bounded pages, then applies changes that arrived during the scan. Attachment
fetches now fail visibly if a file is missing instead of returning a partial list.

Source review and limits are recorded in
`docs/audits/notion-mail-replacement-2026-09-06.md`. Provider recovery and the
combined release gate still need to pass before cutover.
