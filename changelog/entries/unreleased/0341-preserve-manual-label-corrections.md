---
id: 0341
title: 'Keep manual label removals during later automatic labeling'
status: unreleased
category: Fixed
tags: [mail, ai]
---

Removing a custom label in Todus records that choice after Gmail accepts the change.
Later automatic labeling of the same thread skips that label. Manual Add clears the
choice. An explicit reviewed batch may apply a label without deleting the saved choice.

Provider writes for manual, automatic and reviewed labels are serialized per thread
and account. Stable Gmail label IDs take precedence over lookalike names. Cache refresh
uses provider state even when a later local step fails.

Renaming a label preserves its ID and the choice. Deleting and recreating a label makes
a new ID. Changes made only in Gmail's UI are not recorded. This preserves corrections;
it does not claim generalized AI learning from examples.

Independent source review passed. Focused tests were written but not run. Real Gmail
mutation races and classifier quality remain part of live acceptance.
