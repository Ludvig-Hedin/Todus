---
id: 0347
title: 'Native mail: replies to your own mail, safer sends and steadier rollbacks'
status: unreleased
category: Fixed
tags: [ios, macos, mail]
---

On macOS and iOS a plain Reply to a message you sent yourself (a follow-up, or from
Sent) now goes to that message's recipients, like Gmail, instead of to you. A Gmail
sync that finishes in the background no longer replaces a search or folder that is
still loading with the inbox.

iOS sends now carry a content-scoped idempotency key, so a send that timed out after
the server delivered it cannot go out twice on retry. A failed mark read, mark unread
or star no longer brings back a thread archived in the meantime, and Undo archive no
longer blinks the row out when a refresh lands before Gmail re-adds the Inbox label.
Signing out clears the account list, so the next user's composer can't offer the
previous user's addresses.

On macOS a pasted "Jane Doe <jane@x.com>" recipient keeps the address instead of
blocking Send. A cancelled forward or AI-drafted reply is restored when reopened. A
failed archive, delete or move returns the thread to the folder it came from, never to
another folder or twice. Signing out clears the Move to… label list.

Evidence: macOS built from a clean copy of HEAD plus these changes. iOS first failed
at link because the disk filled (`errno=28`); on 2026-10-22 a clean copy of 0ef81a8a
built for the iOS Simulator (BUILD SUCCEEDED). No device or live mailbox test ran.
