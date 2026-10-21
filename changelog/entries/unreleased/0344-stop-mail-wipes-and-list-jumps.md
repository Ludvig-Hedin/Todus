---
id: 0344
title: 'Stop native mail from wiping the mailbox and undoing actions'
status: unreleased
category: Fixed
tags: [ios, macos, server, mail, sync]
---

The macOS app called the destructive `mail.forceSync` on every launch and focus,
and iOS fell back to it whenever a soft sync failed or synced nothing. Each call
dropped every stored folder on the server, so the inbox emptied and Sent/Archive
went blank until a rebuild. Both apps now use the non-destructive `mail.softSync`
only, list stored mail first and sync in the background. The server's own stale
inbox check no longer runs the destructive rebuild for an empty inbox; it only
backfills a shard with no stored threads, and its soft sync now survives the
response via `waitUntil`.

Background refreshes keep rows already paged in below the first page, instead of
snapping the list back to 50. Archive, delete, move and read changes made within the
last minute are re-applied over refreshes that raced them, so actions no longer undo
themselves. The forceSync-era guards that froze the list when mail was archived on
another device are gone. Mac ⌘R refreshes the visible folder or search instead of the
inbox. A sent reply now appears in its thread. The Mac marks a thread read when it
opens, not after the AI summary. The iPhone inbox no longer jumps on return from a
thread, and search results stay when you come back. The iPhone compose screen is split
so the current compiler can type-check it.

On the server, trash also removes INBOX locally, star and important toggles read the
stored labels, thread sync replaces Gmail labels with the thread's label set, a
not-yet-stored thread opens on the first try, and a temporary Gmail watch error no
longer wipes the account's tokens.

Evidence: macOS built from a clean HEAD copy with the first round of these changes.
The iOS build at HEAD fails in the compose screen before this change; the split was
not compiled because the disk filled. Every changed file passed a parse check.
Two independent reviews ran and their findings were applied. No runtime, device or
live mailbox test ran, and the server changes are not deployed.
