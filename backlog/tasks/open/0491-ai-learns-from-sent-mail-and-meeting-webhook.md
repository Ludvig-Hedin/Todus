---
id: 0491
title: "Give sent-mail style learning an off switch, and make meeting transcripts arrive"
status: open
priority: P1
tags: [server, ai, privacy, meetings]
files:
  - apps/server/src/trpc/routes/mail.ts
  - apps/server/src/services/writing-style-service.ts
  - apps/server/src/routes/recall-webhook.ts
created: 2026-12-12
source: Marketing site fact check (changelog 0361)
---

Found in the code, not tested live.

- **Style learning has no switch.** Every email sent directly goes to `updateWritingStyleMatrix`,
  which sends its text to a model provider. No setting turns it off. The site's FAQ and the privacy
  policy now say that it happens. Whether it should be opt-in is an owner decision.
- **Meeting transcripts are probably never saved.** `recall-webhook.ts` reads `data.bot_id` and waits
  for `bot.status_change`; Recall's docs describe `data.bot.id` and events such as `bot.done`. With
  the signature problem in 0486, no transcript means no recap or to-do list. The site does not mention
  meetings until one real call has gone all the way through.
- The read switches in AI settings are covered by 0486.
