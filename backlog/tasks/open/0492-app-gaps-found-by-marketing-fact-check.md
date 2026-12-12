---
id: 0492
title: Small app gaps found while fact-checking the marketing site
status: open
priority: P2
tags: [web, ios, macos, ai]
files:
  - apps/web/app/(routes)/mail/chat
  - apps/web/components/mail/mail-content.tsx
  - apps/macos/TodusMac/Views/Settings/MacSettingsView.swift
created: 2026-12-12
source: Marketing site fact check (changelog 0361)
---

- `/mail/chat` (web) shows raw Markdown and raw `ui-spec` blocks in answers.
- Web tasks do not show or link the email they were made from; iPhone does.
- Doc workspaces cannot be renamed.
- Signatures are saved per device on iPhone and Mac, and iPhone has one for all accounts.
- iOS never calls the Reminders reconcile step, so it only imports.
- iOS: the round buttons in an open email cover "Draft reply".
- macOS Settings links to `hello@todus.app`, which has no mailbox (user task 0018).
- Email bodies are always white in dark mode on the web. The server themes them with `:host`,
  which has no effect now that they are shown in an iframe. Decide which one is meant.
- Summaries and automatic labels are off in production (`DISABLE_WORKFLOWS`). When they are turned
  on, the site can say so.
- `apps/web/components/home/hero-demo/` is the old homepage demo and is no longer used.
