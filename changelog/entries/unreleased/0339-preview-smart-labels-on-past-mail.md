---
id: 0339
title: 'Preview smart labels before applying them to past mail'
status: unreleased
category: Added
tags: [web, mail, ai]
---

Auto label now has a separate past-mail preview. Search or choose up to 20 threads,
review the actual classifier's suggested labels, and apply only selected results.
Rules used for a batch stay fixed. Preview never changes labels or saves future rules.
The account-owned batch keeps progress for 24 hours with pause, resume and explicit retry.
Processing needs the panel open; it is not a background whole-mailbox job.

Optional agency starter rules add editable Clients, Team, Finance, Scheduling and
Reading examples. Existing rules stay unchanged until the user saves the edited list.

The shared additive apply path now resolves newly created Gmail label IDs before use
and refreshes authoritative thread state. Inbox and existing labels stay in place.

Source review and fake-provider browser checks are recorded in the replacement audit.
Tests were added but not run. Real AI quality and Gmail writes remain unverified.
