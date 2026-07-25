---
id: 0329
title: "Web search covers events/docs/people, calendar gains an agenda view, launch settings finally apply, and three real bugs are fixed"
status: unreleased
category: Fixed
tags: [web, search, calendar, settings, ai-chat]
---

Second web-parity pass. The first one closed the missing tRPC surfaces; this one goes after
the places where web was narrower than iOS/macOS in behavior rather than in API coverage,
plus the bugs found while reading that code.

**Global search matched only two of iOS's four scopes.** `GlobalSearchView` searches tasks,
emails, calendar events and people; web searched tasks and emails. Events, docs and people
are now sections on `/mail/search`, with tabs generated from whichever sections have
results. Events mirror the iOS approach — Google Calendar has no substring search, so one
wide window (6 months back to a year ahead) is pulled and filtered client-side. People come
from `mail.listSenders`. Clicking a person opens the inbox filtered to `from:<email>`; note
that the thread list reads its query from the `useSearchValue` Jotai atom rather than the
URL, so the row seeds the atom before navigating — a `?q=` link would have been silently
ignored.

**Calendar had no agenda view.** iOS `CalendarViewMode` offers day / multi-day / month /
year / **list**; web stopped at year. `CalendarGrid` gains a `list` mode: a chronological
60-day agenda that groups events and due tasks by day and skips empty days. The event fetch
window widens for that mode, since the month-shaped window would have truncated it after a
fortnight.

**Settings that did nothing now do something.** `userSettingsSchema` documents a block of
keys as shared with the iOS/macOS `@AppStorage` values. The web Settings UI wrote all of
them; a grep showed nothing outside the settings pages ever read any of them. Four are now
wired: `openOnLaunch` and `resumeLastViewedPage` (every authenticated entry point now lands
on `/mail`, which resolves them, instead of hard-coding `/mail/inbox`), `defaultTaskView`
(seeds the tasks view when this device has no local pref yet), and `showUnreadBadge`
(suppresses the sidebar count, matching `MacSidebarView`). The seven still-dead keys —
including `aiTone`, which no server code reads either — are catalogued in backlog 0476
rather than half-wired here.

**Three bugs, all found by reading the newly reachable code:**

- `/mail/chat`'s unmount cleanup never fired. The effect had an empty dependency array, so
  its cleanup closed over the first render's `isLoading`, which is always `false` — the
  in-flight stream it was written to abort was never aborted. Now read through a ref.
- Loading a saved conversation immediately re-saved it. `prevUserMsgCountRef` wasn't synced
  to the loaded messages, so the "new user message" effect saw the count jump from 0 to N,
  flipped `isSaved` back to false, and the auto-save effect wrote back the conversation that
  had just been read.
- The daily-brief bell's unread dot could not be dismissed. `briefingLoadedAt` was computed
  as `Date.now()` during render, so it advanced past `lastSeenAt` on the very next render
  after the popover closed and the dot immediately reappeared. It now uses the query's
  `dataUpdatedAt`, which stays fixed until the brief actually refetches.

Three backlog items were closed as already-resolved after verifying them against the code:
the `/forgot-password` dead link (0020 — both routes exist), the `typeActions.size` cleanup
leak (0100 — already `=== 0`), and the hardcoded navigation labels (0471 — the catalog keys
existed; the `docs` and `chat` sidebar entries now use them).
