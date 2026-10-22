---
id: 0356
title: Match iOS sheet headers and allow short sheets to dismiss with a pull
status: unreleased
category: Fixed
tags: [ios, design]
---

- Shared sheet navigation headers use the sheet background.
- Short sheet content no longer forces vertical bounce, leaving downward pans available for native dismissal.
- EventKit details from Calendar, Home and assistant cards share the header and body surface, with 16pt above the event title.

Static review and diff checks passed. Local simulator build blocked by the RAM guard (19% reclaimable, 20% required). Disk space also exhausted during verification. Visual and gesture checks remain unverified.
