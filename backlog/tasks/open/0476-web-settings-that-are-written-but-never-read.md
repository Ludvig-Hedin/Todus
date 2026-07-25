---
id: 0476
title: "Seven synced settings are configurable on web but nothing reads them"
status: open
priority: P2
tags: [web, settings, parity, dead-config]
files:
  - apps/web/app/(routes)/settings/general/page.tsx
  - apps/web/app/(routes)/settings/ai/page.tsx
  - apps/web/components/ui/app-sidebar.tsx
created: 2026-07-25
---

`userSettingsSchema` (`apps/server/src/lib/schemas.ts:224-252`) documents a block of keys as
"Cross-device sync additions — keys match iOS @AppStorage + macOS @AppStorage so all three
platforms read/write the same record". The web Settings UI writes all of them. On
2026-07-25 a grep for each key outside `apps/web/app/(routes)/settings/**` returned **zero
hits** for every one of them: the toggles rendered, saved, and did nothing.

Four have since been wired (see the resolution note below). These remain dead on web:

| Key | Native consumer | Status on web |
|-----|-----------------|---------------|
| `compactSidebar` | `MacSidebarView.swift:8,251-252`, `MacRootView.swift:766-768` (padding + sidebar width) | dead |
| `focusModeEnabled` | `MacAppServices.swift:492` → `mac_focus_mode_enabled` | dead |
| `groupByThread` | `MacAppServices.swift:493` → `threadGroupingEnabled`; iOS `AppServices.swift:1060` | dead |
| `taskRemindersEnabled` | iOS `AppServices.swift:102,522` | dead (web has no local reminder scheduler) |
| `calendarRemindersEnabled` | iOS `AppServices.swift:103,530` | dead (same) |
| `hideAppleSideGmailDuplicates` | no consumer found on **any** platform | dead everywhere |
| `aiTone` | iOS `AppServices.swift:101,473` only | dead on web **and** dead server-side |

`aiTone` deserves separate attention: `grep -rn aiTone apps/server/src` returns nothing
outside the schema, so the tone the user picks never reaches a prompt. It is an iOS-local
preference wearing a synced-setting costume. Either the server should apply it when building
the assistant system prompt, or the setting should stop pretending to be cross-platform.

## Fix shape

Cheap and safe, in order:

1. `compactSidebar` — reduce nav padding / sidebar width in `app-sidebar.tsx`, mirroring the
   macOS values.
2. `groupByThread` — needs care: it changes list semantics, so confirm what
   `threadGroupingEnabled` actually does on macOS before mirroring it.
3. `aiTone` — server-side, in the assistant prompt builder. Decide first whether it is meant
   to be cross-platform at all.
4. `taskRemindersEnabled` / `calendarRemindersEnabled` — only meaningful on web once web push
   schedules local reminders; until then consider hiding these rows on web rather than
   showing dead switches.
5. `hideAppleSideGmailDuplicates` — no consumer anywhere; either implement or delete the key.

Do not leave a switch in the UI that writes a value nobody reads — hide the row or wire it.
