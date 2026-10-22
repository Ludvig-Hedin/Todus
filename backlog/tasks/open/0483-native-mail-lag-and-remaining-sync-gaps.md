---
id: 0483
title: 'Native mail: remove list lag and close remaining sync gaps'
status: open
priority: P1
tags: [ios, macos, server, mail, performance]
files:
  [
    apps/macos/TodusMac/Services/Email/EmailService.swift,
    apps/ios/Todus/Todus/Services/Email/EmailService.swift,
    apps/macos/TodusMac/Views/Email/MacEmailThreadView.swift,
    apps/macos/TodusMac/Views/Email/MacEmailInboxView.swift,
    apps/server/src/lib/server-utils.ts,
    apps/server/src/trpc/routes/mail.ts,
  ]
created: 2026-10-21
source: 'Mail reliability bug hunt, 2026-10-21 (changelog 0344)'
---

Follow-ups from the 2026-10-21 hunt that 0344 did not fix.

- [x] Lag: both apps fetch 50 full threads (bodies) via batched `mail.get` for every
      list refresh; macOS decodes them on the main actor. Build rows from the
      `listThreads` summaries, add a real preview snippet server-side (stored snippet is
      the subject), prefetch detail only for visible rows, decode off-main.
- [x] Mac mail body height jumps on open (fixed in 0345).
- [x] iOS mail body height jumps on open (fixed 200 pt box, `documentElement` measure).
- [x] Mac AI card skeleton pushed the body down; owner chose no layout jumps, moved
      below the messages on Mac and iOS (0346).
- [x] Mac: detail pane `.transition(.opacity)` inside an HStack squeezes the reader
      pane on thread switch; hover state on the whole inbox re-renders every row.
- [x] iOS: Undo archive can flicker if a poll lands before the server re-adds INBOX;
      failed markAsRead/star rollbacks re-insert archived rows.
- [x] iOS: Gmail token expiry returns UNAUTHORIZED like an app session expiry and the
      banner signs the user out of the whole app (`trpc.ts:216`).
- [ ] Server: each read/archive/trash finds the shard by parsing the full R2 thread
      blob and then recounts every shard before responding (`server-utils.ts:429-485`).
- [ ] Server: softSync re-fetches unchanged threads; skip by `historyId`.
- [x] Server: `listThreads` probes every shard via `getZeroAgent` even when unused.
- [x] Mac: plain send path does not pass `clientSendId`; retry after timeout can
      double-send.
- [ ] Verify 0344 on device: build both apps, then exercise launch, refresh, archive
      elsewhere, paging, reply, and an inbox-zero account.

2026-10-21: items marked [x] fixed in changelog 0345 (row reuse instead of summary
rows; a real server preview snippet is still open).
- [ ] Push queue `thread-queue-prod` has no `max_retries`/dead-letter queue.

2026-10-22: iOS undo flicker and read/star rollback resurrection fixed in 0347.
