# Web comparison and UI fixes, 2026-09-06

## Result

The active web app has received the confirmed parity and UI fixes below. This is
a source comparison with iOS/macOS plus local web browser evidence. It is not a
claim of complete feature parity or production readiness. Native and backend peer
changes were preserved. No native app was modified by this task.

## Comparison

| Area | Native reference | Web result |
| --- | --- | --- |
| Home urgency | macOS MacHomeView.swift, urgency ordering | Overdue tasks now precede today's tasks; undated doing tasks remain visible |
| Task views | iOS/macOS Domain/TaskViewMode.swift | List, board, table and calendar already existed |
| Task due time | iOS TaskDetailSheet.swift, date/time picker | Added local due-time input; date changes preserve time |
| Task details | Native dismissible detail sheets | Added explicit Close and Escape; narrow-screen width; direct task links |
| Calendar dates | Native date navigation and agenda | Fetch selected week/day, 42-day month grid, year or start-of-day agenda window |
| Calendar accounts | macOS GoogleCalendarService.swift | Secondary calendar discovery and visible IDs per account; edits retain source account |
| Calendar tasks | Native tasks in calendar | Month/day task controls open task details; removed nested buttons |
| Meetings | iOS MeetingsListView.swift, macOS MacMeetingsView.swift | Retry and filtered-empty states; Upcoming groups; responsive toolbar |
| Docs navigation | iOS DocsListView.swift and DocsService.swift | Starred, Recent, nested pages and Unfiled; mobile page drawer |
| Docs writing | Native save feedback and full-screen writing | Sequential snapshots, Saved/Saving/failure and Retry; safe page switches; stable editor on resize |
| Main navigation | Native persistent navigation | Added mobile menu access on non-inbox web routes |
| Search | Native scoped search | Existing web scopes retained; scopes scroll on narrow screens |

## Code changes

The touched web route files are under `apps/web/app/(routes)/mail/`. Shared additions
are `components/docs/doc-layout.tsx` and `hooks/use-doc-autosave.ts`. Existing
`components/docs/doc-tree.tsx` and `components/calendar/calendar-grid.tsx` were
updated. No new dependency, backend contract, schema or design token was introduced.

Docs snapshots include title and body. Route changes wait for successful saves.
Failed saves keep the document mounted so Retry retains all text. Exact document
cache is updated after acknowledgment. The editor initializes once after the initial
read settles, before input is enabled. Browser close prompts while work is pending;
forced tab/process termination is not guaranteed offline storage.

## Browser evidence

Browser checks used the real local React Router app with browser-intercepted sample
API responses. Sample account: Alex Morgan, example.test. No real mailbox or
customer data was used, and no real email, AI request or calendar write was sent.
The sample response handler was temporary and was not added to product code.

- Mobile menu opened, navigated to Docs, and closed after selection.
- Meetings search produced a filtered-empty state; Clear filters restored results.
- Future meeting appeared under Upcoming.
- Task deep link opened the right detail; Close worked; due-time save was exercised.
- Calendar month task opened that task detail. Browser found zero nested buttons.
- Docs text and title DOM remained the same across the 768px breakpoint; unsaved
  text survived resizing.
- Latest Docs text survived immediate navigation and return before the debounce.
- Simulated HTTP 500 kept the document open with unsaved text; Retry saved it.
- Starred page survived navigation and appeared under the Starred filter.
- Docs at 320px had document scroll width exactly 320px.
- Desktop 1440x900, phone 375x812 and 320x740, plus phone dark appearance captured.

Early browser runs served stale transformed modules after file edits. Their resize
failures are not final evidence. The dev server was restarted, the served module
was inspected, and the resize/save cases were repeated against the current code.
Sample fixture-shape and blocked analytics errors were corrected before UI proof.
The simulated save failure intentionally produced an HTTP error in the console.

Screenshots are in [assets/web-parity-2026-09-06](assets/web-parity-2026-09-06/).

| View | Evidence |
| --- | --- |
| Docs phone | [375px](assets/web-parity-2026-09-06/docs-mobile.png), [320px](assets/web-parity-2026-09-06/docs-320.png), [dark](assets/web-parity-2026-09-06/docs-mobile-dark.png) |
| Docs desktop | [Writing](assets/web-parity-2026-09-06/docs-desktop.png), [Starred](assets/web-parity-2026-09-06/docs-starred-desktop.png), [failed save](assets/web-parity-2026-09-06/docs-save-error-desktop.png) |
| Tasks phone | [Detail](assets/web-parity-2026-09-06/tasks-detail-mobile.png), [due time](assets/web-parity-2026-09-06/tasks-edit-mobile.png) |
| Calendar | [Phone month](assets/web-parity-2026-09-06/calendar-month-mobile.png), [desktop](assets/web-parity-2026-09-06/calendar-desktop.png) |
| Meetings | [Phone](assets/web-parity-2026-09-06/meetings-mobile.png), [desktop](assets/web-parity-2026-09-06/meetings-desktop.png) |
| Home | [Phone](assets/web-parity-2026-09-06/home-mobile.png), [desktop](assets/web-parity-2026-09-06/home-desktop.png) |

## Limits and follow-up

No test suite, typecheck or production build was run. File-scoped formatting, source
review, diff checks and the browser checks above were performed. The existing Vite
dev plugin also emitted its own lint diagnostics during startup; this is not a clean
release gate. No push, production deploy or authenticated provider sync was done.

[Backlog 0480](../../backlog/tasks/open/0480-web-native-shared-model-parity-limits.md)
tracks calendar result limits, shared recurring tasks, and the Home 500-task cap.
Native Apple Reminders, EventKit and local MLX have no direct browser equivalent.
The later Notion Mail replacement assessment must prove email delivery, drafts,
scheduling, account routing and AI labeling before recommending this for daily work.
