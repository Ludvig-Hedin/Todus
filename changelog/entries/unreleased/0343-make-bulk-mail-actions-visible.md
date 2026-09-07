---
id: 0343
title: 'Show bulk mail actions and keep the last messages reachable'
status: unreleased
category: Fixed
tags: [web, mail, ui]
---

The previously unused Select all control is now visible and stays mounted. Its full
selection uses the same mailbox and exact filters as the list. Selected mail exposes
Archive, Trash, read/unread and explicit label Add/Remove with the existing Undo path.
Pending work blocks repeated actions. Unsaved replies must save before actions that
remove their thread. Draft IDs are excluded from these thread actions.

The mail list now takes the space below its header. A fixed viewport height previously
placed the last 136 pixels outside the visible desktop panel in the saved-view check.
Saved-view details use a full text row so phone layouts do not squeeze them between buttons.

Phone lists now have room to scroll the final row above floating controls. Desktop
row tools stay within their own row. Full timestamps preserve the timezone offset.
Background account refresh no longer clears an accepted bulk selection.

The fixture browser pass confirmed Undo sends no mutation, failed actions preserve
selection, and explicit labels target the selected account. Independent source review passed. Final browser evidence and limits are recorded in
the replacement audit. No tests, build or real mailbox action ran.
