---
id: 0334
title: 'Harden web mail delivery, account routing, smart labels and calendar edits'
status: unreleased
category: Fixed
tags: [web, mail, calendar, ai, reliability, ux]
---

Web email now preserves failed sends and draft edits, pins actions to their mailbox,
and scopes cached mail and Undo data to the signed-in user. Per-account signatures
are previewed and appended once. Message HTML renders in a scriptless isolated frame
with loading, error, retry and plain-text recovery states. Shared spacing tokens no
longer collapse dialogs. Mobile compose stays outside navigation, new messages clear
stale mailto fields, and message actions wrap with readable labels.

Auto-label rules now drive the processing pipeline. Rules accept approved custom
labels only and add labels without hiding mail or deleting manual labels. Search
covers Gmail mail history. Existing templates insert without replacing draft text.

Gmail label actions now reach the provider. Snoozed messages regain Inbox when due.
Send decisions use one durable record per mailbox and send attempt. Repeated queue
jobs cannot repeat provider delivery. Uncertain results remain visible in Outbox;
cancellation only succeeds before sending starts.

Calendar reads retain partial results and surface failures or truncation. Multi-day
events remain visible on each day. Failed edits stay open. Guest changes and RSVP
use the event's account, provider permissions and conflict checks.

Source review and sample-data browser evidence are documented in
`docs/audits/notion-mail-replacement-2026-09-06.md`. A real provider acceptance run
and the release gate remain separate requirements. No deployment is claimed.
