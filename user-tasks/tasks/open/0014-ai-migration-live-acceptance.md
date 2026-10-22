---
id: 0014
title: "Prepare provider budgets and embedding indexes before AI migration release"
status: open
priority: P1
area: infra
source: "Approved AI model/spend migration, 2026-10-22"
created: 2026-10-22
---

Local code only. No deployment, paid provider calls, remote CI or live data migration is authorized by this item.

- [ ] Confirm `OPENAI_API_KEY`, `OPENROUTER_API_SECRET` or `OPENROUTER_API_KEY`, and `TAVILY_API_KEY` in the intended Cloudflare backend environment. Verify account access to the exact named models without assuming that a set key proves access. Keep keys server-side.
- [ ] Reconcile existing app spend for the current UTC day/month before activating a new ledger. The new guard's empty history does not know prior provider charges. Confirm provider/dashboard caps and the app's USD20/day and USD50/month ceilings before live use.
- [ ] Deploy the `AISpendGuard` Durable Object binding and its appended migration only in a separately authorized backend release. Keep `AI_DAILY_BUDGET_USD=20` and `AI_MONTHLY_BUDGET_USD=50` or lower on paid environments. Staging must resolve the shared production guard, not a separate allowance. Local uses zero budgets and rejects paid calls. Prepare production first; do not call local mocked checks proof of that cross-environment binding.
- [ ] Verify the account's Autumn synchronous API 2.6.0 deduction receipts, exact-event recovery and aggregate balance snapshot match the locally mocked contract before enabling live admission. Ambiguous billing blocks the affected user until reconciled. Do not treat the installed legacy SDK or an HTTP 409 as proof that credits were deducted.
- [ ] Create four separate Vectorize indexes: `threads-vector-staging-embedding3-small-v2`, `messages-vector-staging-embedding3-small-v2`, `threads-vector-embedding3-small-v2`, `messages-vector-embedding3-small-v2`. Each needs1024 dimensions, cosine, and string metadata indexes for `connection` and `thread`.
- [ ] Approve and run a checkpointed, owner-metered reindex before switching readers to those indexes. Reuse existing summary metadata and preserve tenant keys; never copy BGE numeric vectors. Compare eligible counts and representative retrieval before cutover.
- [ ] Authorize a small live acceptance check for cloud chat/tool continuation, Tavily sources, credits denial, cancellation and microphone/playback on web/iPhone/Mac. No quality/latency savings are proven by local mocks.
- [ ] Resolve the external Mem0 spending boundary before calling the USD20/day and USD50/month limits a cap on every AI service. Self-hosted Mem0 is plan-only on the owner's latest instruction. No service has been built or moved, and the existing Mem0 integration remains outside the new provider guard.
