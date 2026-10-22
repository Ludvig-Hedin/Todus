---
id: 0484
title: 'Native mail: daily-use gaps found by the 2026-10-22 bug hunt'
status: open
priority: P1
tags: [ios, macos, server, mail]
files:
  [
    apps/macos/TodusMac/Services/Email/EmailService.swift,
    apps/macos/TodusMac/Services/API/TodosAPIClient.swift,
    apps/macos/TodusMac/Views/Email/MacEmailComposeView.swift,
    apps/ios/Todus/Todus/Services/Email/EmailService.swift,
    apps/ios/Todus/Todus/Features/Email/EmailComposeView.swift,
    apps/ios/Todus/Todus/Domain/EmailModels.swift,
  ]
created: 2026-10-22
source: 'Read-only Mac and iOS bug hunts, 2026-10-22 (changelog 0347 fixed the rest)'
---

Verified by code reading; not reproduced in a running app.

- [ ] Drafts folder is always empty on both apps: `listThreads` for drafts returns
      Gmail draft ids, the apps call `mail.get` with them and drop every row.
      Owner decision pending on syncing drafts to Gmail vs device-only.
- [ ] Spam / Trash / Archive / Sent: Archive and Delete change nothing server-side
      (`bulkArchive` removes INBOX, `bulkDelete` adds TRASH); the row returns after
      ~60 s. No Not spam / Move to Inbox. Owner decision pending on per-folder actions.
- [ ] Multiple accounts: the apps never send `?connectionId=`, so every request and
      every send uses the default account; iOS account chips change nothing; the From
      picker only rewrites the From header.
- [ ] Forward drops the original attachments and the "Forwarded message" header
      (both apps; server ignores `isForward`).
- [ ] iOS: Gmail drafts inside a thread render as sent messages and can become the
      reply target (`isDraft` flag not decoded); AI "Draft reply" leaves its Gmail
      draft behind after send (no `draftId` passed).
- [ ] iOS: composing before accounts load sends without a From address
      (`fromEmail` nil → server writes "undefined").
- [ ] Mac: failed archive/delete/star/read shows no error unless the list is empty.
- [ ] Mac: sidebar Email badge counts unread rows of the visible list (any folder or
      search), not the inbox.
