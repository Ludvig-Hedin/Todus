---
id: 0332
title: "Fix web mobile navigation, document saves, task details and calendar parity"
status: unreleased
category: Fixed
tags: [web, docs, tasks, calendar, meetings, ux]
---

The web app now exposes phone navigation outside the inbox, keeps document writing
full width on phones, and retains pending document edits across page changes. Save
status, failure feedback and Retry make save failures visible. Editor initialization
and document cache updates no longer replace newer edits with stale content.

Docs navigation gains Starred, Recent and nested pages.

Tasks gain due times, working Close controls, narrow-screen sheets and direct detail
links. Calendar tasks open those details, day view retains tasks, month cells use
valid separate controls, visible dates are fetched, and secondary calendars load per
account. Event writes use the originating account and calendar permissions. Home
shows overdue work first. Meetings gains retry, filtered empty states, Upcoming,
and a responsive toolbar. Search scopes scroll within narrow screens.

Source review and local browser checks used sample API data. Screenshots and the
remaining limits are in docs/audits/web-parity-2026-09-06.md. No production deploy
or authenticated provider sync is claimed.
