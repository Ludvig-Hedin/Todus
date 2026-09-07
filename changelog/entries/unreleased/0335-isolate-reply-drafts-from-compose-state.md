---
id: 0335
title: 'Preserve draft recipients, files and reply identity'
status: unreleased
category: Fixed
tags: [web, mail, reliability]
---

A stale standalone draft ID could make Reply load the wrong saved message and
recipients. Reply actions now start from explicit reply state. Opening a known
provider draft remains separate from starting a new reply.

Reply sessions now stay in one mail-layout dock while the reader changes. Navigation
waits for the current save; failures keep the reply available. Keyboard actions also
wait before moving focus or marking another message read. Each draft session starts
with a fresh provider read and keeps its loaded snapshot while editing. A failed
autosave stops repeating the same request and shows Retry save.

Google draft parsing preserves nested content, recipients, attachments and reply
metadata. Failed file or draft loads stay visible and cannot silently remove saved
content. Quoted sender and subject fields are escaped as plain text.

The follow-up source review and local browser evidence are recorded in
`docs/audits/notion-mail-replacement-2026-09-06.md`. Real provider checks and the
combined release gate remain required before cutover.
