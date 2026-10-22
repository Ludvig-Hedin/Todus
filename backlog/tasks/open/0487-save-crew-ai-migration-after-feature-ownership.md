---
id: 0487
title: "Save crew AI migration deltas after the existing feature's ownership is resolved"
status: open
priority: P1
tags: [ai, server, ios, macos, integration]
files: [apps/server/src/lib/ai/crew.ts, apps/server/src/routes/ai.ts, apps/server/src/routes/agent/tools.ts, apps/ios/Todus/Todus/Services/AI/AIChatService.swift, apps/macos/TodusMac/Services/AI/MacAIChatService.swift]
created: 2026-10-23
source: "Approved AI modernization in a shared dirty checkout"
---

The parallel-research feature, native CrewRunner files and related route/client hunks were already uncommitted before this AI migration. Their owner is not established. Preserve that work and the unrelated staged backlog moves. Do not fold the earlier feature into an AI commit by staging whole mixed files.

The owned migration snapshot excludes that feature. The shared working tree also contains its approved migration deltas: owner-metered Luna research/high, bounded two-worker execution and tool rounds, SDK compatibility, corrected thread-summary arguments, provider-key gating, and native cleanup of crew progress after errors. Those deltas depend on the earlier feature and remain local until it can be saved safely.

- Establish the previous feature's owner and save/review that feature through the normal project workflow.
- Retain the migration deltas and verify the eventual combined release snapshot. The 69 focused tests and web/iOS/backend builds recorded in the [canonical plan](../../../docs/plans/doing/2026-10-22-ai-modernization.md) ran against the shared working tree, not a fresh release checkout.
- Do not ship the new native OpenAI voice adapter against the old Gemini backend. Coordinate the matched backend/native rollout, model credentials, embedding indexes and live acceptance in [user task 0014](../../../user-tasks/tasks/open/0014-ai-migration-live-acceptance.md).

Root retains the initial baseline and exact owned patches locally under `/tmp/todus-*-20261022*` and `/tmp/todus-owned-save-20261023/` while this save boundary remains open. No source or previous feature was removed.
