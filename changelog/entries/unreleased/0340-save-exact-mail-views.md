---
id: 0340
title: 'Save exact mailbox views and preserve damaged settings'
status: unreleased
category: Added
tags: [web, mail]
---

Saved views store an exact Gmail query, owned mailbox, folder and Threads or People
display. The list, bulk selection and live updates use the same scope. People groups
only matching loaded mail. Views can be edited, deleted and cleared without moving mail.
Unreachable saved searches and unsafe global search storage are replaced by user scope.

Missing or unreadable view settings and mailbox ownership stop the view rather than
showing a different inbox. Invalid stored settings are never erased by a read. Repair
is explicit. A settings save preserves fields that the caller did not edit.

The shared select menu now opens above dialog panels, so mailbox and folder choices
can be clicked. Browser screenshots and acceptance limits are in the replacement audit.
No tests or build ran; live provider behavior remains unverified.
