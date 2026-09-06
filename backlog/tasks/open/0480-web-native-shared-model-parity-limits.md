---
id: 0480
title: "Complete shared calendar pagination and recurring task parity"
status: open
priority: P2
tags: [web, calendar, tasks, parity]
files:
  - apps/server/src/trpc/routes/calendar.ts
  - apps/server/src/trpc/routes/tasks.ts
  - apps/server/src/db/schema.ts
created: 2026-09-06
source: docs/audits/web-parity-2026-09-06.md
---

The 2026-09-06 web pass closed gaps supported by current APIs. These remain:

- `calendar.eventsMulti` accepts at most 250 results per calendar and returns no
  continuation cursor. Long agendas and year views can truncate busy calendars.
  Add a paged API contract and exercise a calendar with more than 250 events.
- macOS recurrence and advance-on-complete exist in MacTasksView, but the shared
  server task schema and sync contract have no recurrence field. Define recurrence,
  timezone and completion semantics in the shared model, migrate, then expose web UI.
- Home reads the first 500 tasks. Accounts above that cap can hide older overdue work.
  Add a server-side due-work query or paginate before selecting Home urgency items.

Native Apple Reminders, EventKit and local MLX are device integrations. Browser
exposure requires a deliberate shared service or browser-supported implementation.
Do not represent a visual button as feature parity.
