---
id: 0337
title: 'Keep live mail updates scoped to the owner'
status: unreleased
category: Fixed
tags: [web, mail, security]
---

Mail updates belong to the mail shell instead of depending on an open AI panel.
One connection per enabled account is shared with chat. Events refresh the correct
account's reader and both inbox query types.

Agent requests require a valid session and ownership of the named mail account.
Shared anonymous names and other agent namespaces are refused. Invalid MCP requests
no longer log request headers that may contain credentials.

The account avatar context menu now forwards events to its button. Draft save
failures still block changes to the default account.

Source review and browser proof are separate from the required live provider and
release checks in `docs/audits/notion-mail-replacement-2026-09-06.md`.
