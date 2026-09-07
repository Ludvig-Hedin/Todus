---
id: 0338
title: 'Suggest checked calendar times inside email'
status: unreleased
category: Added
tags: [web, mail, calendar]
---

Compose and reply can insert up to five meeting times from selected Google calendars.
The picker shows the timezone and working hours. It reads all selected calendars and
checks them again before adding text to the unchanged draft. It does not book events.

Calendar discovery now reports missing account access and incomplete pages instead
of silently returning a partial set. The free/busy endpoint rejects incomplete results.

Desktop and phone screenshots plus fake-provider failure checks are in the Notion Mail
replacement audit. Source tests were added but not run. Real Google access and the
combined release gate remain required before cutover.
