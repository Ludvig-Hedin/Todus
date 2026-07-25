---
id: 0471
title: "Navigation labels fall back to hardcoded English"
status: done
priority: P4
tags: [web, todo-sweep, i18n]
files: [apps/web/config/navigation.ts]
created: 2026-07-25
source: code TODO/FIXME sweep
---

`apps/web/config/navigation.ts:178` and `:199` — `TODO(i18n): Replace the English fallback once locale catalogs add this key.` Two nav entries bypass Paraglide and ship English to every locale.

## Fix shape

Add the missing keys to `apps/web/messages/` and swap the fallbacks for the compiled Paraglide accessors.


## Resolution — 2026-07-25

The keys were already in the catalogs — the TODOs were stale. `messages/en.json` has
`navigation.settings.ai` ("AI & Models"), `navigation.settings.billing` ("Billing"),
`navigation.sidebar.docs` ("Docs") and `navigation.sidebar.chat` ("AI Assistant"), and
`paraglide/messages/_index.js` exports the compiled accessors.

Both TODO comments are removed. The two entries they marked were already calling
`m['navigation.settings.ai']()` / `m['navigation.settings.billing']()`. Separately, the
`docs` and `chat` sidebar entries *were* shipping literal English strings; both now use
their Paraglide accessors. No nav *item* label in `config/navigation.ts` is hardcoded any
more. One literal remains at `config/navigation.ts:167` — the `'Settings'` **section**
heading, which is a different (unticketed) string; left as-is.
