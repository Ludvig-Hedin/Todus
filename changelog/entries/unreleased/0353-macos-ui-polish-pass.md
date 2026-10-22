---
id: 0353
title: "Mac app looks calmer and no longer breaks at smaller window sizes"
status: unreleased
category: Fixed
tags: [macos, design]
---

A polish pass over the Mac app shell.

- **No more blue.** Selected sidebar rows, tab switchers, primary buttons and unread dots are neutral. The app's accent fell back to the system blue even though it was designed to be monochrome.
- **Clear top bar.** A hairline now runs under the window toolbar so the page's column dividers end on a line. The toolbar icons share one style, and the lone "Mark all read" button that sat in the middle of the bar moved into the ⋯ menu (⌘⇧M still works).
- **Assistant panel.** The empty state sits against the left edge instead of floating in the middle, "Prompt library" is gone, the message box has its own raised background, and the History button no longer truncates to one letter.
- **Narrow windows.** Tasks, Docs and Calendar headers no longer wrap their buttons onto several lines; labels collapse to icons (Tasks, Docs) or the controls drop to a second row (Calendar). The Docs split and the inbox list can no longer be dragged wider than the window, which pushed the sidebar off-screen.
- **Mini calendar** in the sidebar showed days from the 7th onward; the first week is back.
- **Guests and expired sessions.** Email, Docs and Meetings show "Sign in to use …" for guests instead of connection errors, the assistant offers Sign In, and the user menu says Sign In instead of Log Out. When a signed-in session expires, a bar with a Sign In button appears above every page; guests no longer trigger it.
- Small text in the sidebar, assistant panel and Docs sidebar went up a point.

Local verification (2026-10-22): Debug build succeeds; Home, Tasks, Calendar, Meetings and Inbox checked in screenshots as a guest at 1100×720 and full size. Signed-in Docs and Inbox layouts and the expired-session bar were not checked on screen.
