---
id: 0486
title: "AI audit: permission, confirmation and context blockers before daily production use"
status: open
priority: P1
tags: [ai, web, ios, macos, server, audit]
files: [apps/server/src/routes/agent/tools.ts, apps/server/src/routes/recall-webhook.ts, apps/ios/Todus/Todus/Services/AI/AIChatService.swift, apps/macos/TodusMac/Services/AI/MacAIChatService.swift]
created: 2026-10-22
source: "Owner-requested cross-platform AI production audit"
---

Source-confirmed findings, not reproduced live. The owner approved a model/spend migration and an audit. The separate product/permission repairs below still require an owner decision; this item is not blanket permission to change UX.

See [the canonical acceptance record](../../../docs/plans/doing/2026-10-22-ai-modernization.md) for evidence and boundaries.

- Web saves email read/send permissions but normal backend tools do not honor them. Settings lookup failure also grants task/calendar writes.
- Mac executes email sends and destructive tool actions without the review gates used on iPhone.
- Recall's custom signature verifier differs from the provider's documented webhook protocol. A configured secret rejects legitimate events; missing configuration allows unsigned events.
- iPhone Stop followed immediately by Send can let the cancelled stream flush/clear the next stream's shared buffers.
- Native tool follow-ups drop attachments and resolved mention/search evidence. Reopened Mac conversations retain file names but lose usable attachment payloads.
- Native tool-step exhaustion can display Done without producing the requested answer.
- Native task creation ignores some advertised priority/folder arguments.
- Meeting recap/Q&A prompts silently omit later transcript text. Generated meeting JSON lacks shape validation.
- Group AI failures have no visible persisted failure state.
- The main Mac voice panel cannot execute the actions available in its separate voice coordinator.
- Local model settings advertise tools, but local chat sends no tools and ignores tool-call events.
- Mac local recommendations do not consistently check actual Apple Intelligence availability or free disk space.

## Fix shape

Agree the intended confirmation/permission and unfinished-result behavior first. Repair each confirmed path with an isolated mocked reproduction and the actual relevant screen/state. Do not send real email, delete real records, invoke paid providers, or expand action permissions to verify the audit. Keep local mode local.
