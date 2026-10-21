---
id: 0345
title: 'Faster native mail lists, steady mail bodies and Mac new-mail alerts'
status: unreleased
category: Fixed
tags: [ios, macos, server, mail, performance]
---

List refreshes on macOS and iOS reuse rows whose latest message is unchanged, using
the `listThreads` summary, and download full bodies only for new or changed threads.
Before, every poll, focus and return to the inbox re-fetched 50 full threads. On iOS a
changed thread whose fetch fails keeps its previous row.

On both apps a mail body stays hidden until its first height measurement and then
appears once at its real height, measured from the body (with its margins) so short
mail no longer sits in a fixed 300 pt (macOS) or 200 pt (iOS) box. iOS re-measures once
more after late images. The reading pane no longer splits its width while switching threads, and
hovering the list no longer re-renders the whole inbox and the open thread.

The macOS app now posts the existing new-mail notification for new unread inbox mail,
including replies to known threads, while Todus is not the frontmost app. It checks
stored mail every 90 s and syncs Gmail every fourth check. Clicking opens the thread.

An expired Gmail connection no longer signs the whole app out on iOS or shows "sign in
again" on macOS; macOS shows the existing Connect Gmail state. The iOS compose screen
is split so the current compiler can type-check it; the iOS app builds again. Plain
Mac sends carry a content-scoped idempotency key, so a retry after a timeout cannot
send twice. The server's inbox read no longer probes every shard, and the Gmail watch
setup no longer logs the service account's private key.

Evidence: both native apps built from a clean copy of HEAD plus these changes.
Changed server files passed a parse check; the server package cannot type-check on
this machine (backlog 0478). An independent review ran and its findings were applied.
No device, runtime or live mailbox test ran, and the server changes are not deployed.
