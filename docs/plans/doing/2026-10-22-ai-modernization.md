# AI modernization, 22 October 2026

**Status: Partial. Implemented in local app code; product journeys remain unverified. Not deployed.**

This is the approved migration plan and its current acceptance record. It does not establish that the new models, credentials, indexes, microphone flows or spending controls work in production. Focused local checks cover **69 unique tests**, including actual installed SDK request/continuation serialization against a mocked provider and the final financial/WAV cases. The web production build, iOS Debug simulator build and final backend dry-run bundle passed. The web build emitted existing lint/source-map warnings; it is not a lint pass. The Mac build, device journeys and paid provider calls remain unchecked.

## Approved outcome and decisions

Decision source: Ludvig approved the revised model proposal in the working conversation on 22 October 2026, then required hard AI credit/spending protection and corrected Luna's reasoning levels. This correction supersedes every `Luna none` recommendation in the earlier report.

- Use the same cloud text choices and backend task policy across web, iPhone and Mac.
- GPT-6 Luna always has reasoning. Use **low** for interactive small jobs and **high** for work that can take longer. Never use `none`.
- Claude Haiku 5.5 uses **medium** as the normal assistant/meeting choice. The proposal permits high for harder work, but automatic escalation to high is not implemented or verified.
- GPT-6.1 Sol uses **low**, for the highest-capability jobs. No routine chain that sends every request through several models.
- Tavily **basic** replaces Perplexity for web search. Preserve source URLs and use an approved text model when synthesis is needed.
- JEV is a bounded classification pilot. It stays **off by default**, runs only in shadow mode, and cannot change live labels. Luna remains the live classifier until representative evaluation supports a change.
- Embeddings move to `text-embedding-3-small` in **separate indexes**. Historical vectors require a metered rebuild; old BGE vectors must not be mixed with the new model.
- Unify cloud voice on GPT-Realtime-2.1 Mini. Preserve genuinely local operation without silently uploading to the cloud.
- GPT-Transcribe and Qwen3.5 4B / Gemma4 E2B remain candidates subject to the evidence and runtime prerequisites below.

## Local implementation snapshot

These are source changes, not production acceptance. Existing unrelated work in the shared checkout was preserved.

| Area | Local implementation | Acceptance still needed |
|---|---|---|
| Cloud catalog | The web, iOS and Mac expose Sol, Haiku and Luna with Haiku as default. Old cloud IDs normalize to the approved catalog. Explicit local choices are retained. | Cross-platform selection, persistence and actual authenticated model calls. |
| Model policy | Chat and meeting tasks use Haiku medium. Titles, compose, search, summaries, labels, extraction, profiles and research use Luna; nonurgent summary/classification/extraction/profile/research tasks use high, other Luna tasks low. Sol selection uses low. | Representative Swedish/English quality, latency and cost checks. No measured improvement is claimed. |
| Provider protocol | OpenAI text runs through the SDK Responses integration. A compatibility bridge preserves client tool IDs, arguments, outputs, text/reasoning deltas and usage. Opaque Responses output/continuation state is retained server-side by authenticated user/model. | A real tool continuation, including opaque reasoning state, with supported provider credentials. |
| Email/background AI | Older fixed Gemini, Scout and BART text calls use the task policy and owner identity. Short summaries share a seven-day owner/text cache. Action-line timeout aborts the provider request. Explicit Ollama settings stay local. | The actual compose, subject, summary, label-preview and automatic-workflow journeys. Oversized contexts must fail honestly rather than imply full coverage. |
| Web research | One Tavily basic request, up to five sources, ten-second timeout, no auto-upgrade or generated Tavily answer. Source excerpts/URLs are preserved. | Source display and a representative answer in each client. |
| Parallel research | Fixed Luna research/high, 4,096 output tokens including reasoning, at most four agents queued through two workers, two tool rounds per agent. Nested read tools run sequentially. Thread-summary arguments now use `id` consistently. | A search-to-thread-read crew journey and cancellation/error behavior. |
| JEV labels | Pinned `jev-1.14.0`; at most 12 rules and 12,000 evidence characters, five-second timeout, no retry, reserved input cost. Aggregate comparison only. | Explicit pilot configuration and representative Swedish/English evaluation before any routing or live-label decision. |
| Embeddings | One metered helper uses `text-embedding-3-small`, 1,024 dimensions, no retry, ten-second timeout and at most 8,192 UTF-8 input bytes. Workflow writes supply the mailbox owner. | Create and populate the separate indexes, then compare retrieval and summary-by-ID behavior. |
| Voice | Web and native adapters use OpenAI GA realtime events through authenticated Todus `/api/ai/voice-ws`; fixed `gpt-realtime-2.1-mini`, `marin`, PCM 24 kHz. The server owns provider admission and limits. | Real microphone/playback, interruption, multiple tool outputs, budget denial and reconnect on web/iOS/Mac. |
| Recorded audio | The existing mini-transcribe family remains, pinned to `gpt-4o-mini-transcribe-2025-12-15`. The bounded endpoint accepts validated PCM16 mono WAV up to 60 seconds and uses a 45-second abort. | Endpoint compatibility and target-device audio checks. GPT-Transcribe needs quality evidence before replacing it. |
| Offline models | Existing installed models and explicit local operation are retained. | The pinned MLX runtime lacks Qwen3.5/Gemma4 loaders. Upgrade and verify actual loading, RAM and latency on target devices before changing the catalog. |

Release and audit follow-ups: [live acceptance prerequisites](../../../user-tasks/tasks/open/0014-ai-migration-live-acceptance.md), [separate daily-use audit repairs](../../../backlog/tasks/open/0486-ai-audit-daily-use-blockers.md).

### Local verification and resource record

- Root is the verification owner. Checks use the installed RAM/process guards. The owner approved only fixed Todus dependency/build operations in `agent-heavy-run`; admission floors, heap limits and process registration stay in place. No remote CI or full suite ran.
- Sixty-nine unique focused tests passed. The earlier 41 cover ledger rules, provider pricing, Tavily, JEV, client protocol compatibility, installed SDK wire serialization/continuations, response-state expiry, model routing, embeddings, provider admission and voice relay limits. The final batch covers 32 financial/WAV cases, including four previously counted guard cases. One replay fixture reused a consumed mocked Response; after correcting it to return a fresh response per call, all eight tests in that file passed. The other 24 cases passed in the preceding run and were reused.
- The active web production build and iOS Debug simulator build passed. The final backend dry-run passed after the latest debit/RAG integration. Mac compilation and real product/device journeys remain unchecked. No general TypeScript/lint pass is claimed.
- The completed iOS supervisor `32990`/child `33053` released its lane. After native owner thread `2586075f-3515-4e7a-b30e-6c8ca203933d` returned the short window, root waited for peer focused jobs and disk cleanup, then ran only the focused cases and backend dry-run. Those jobs have exited. The next heavy/focused window was returned directly to release coordinator `c6addd4c-9735-4531-adf9-139e02f76529`; no further large Todus/Soma batch is started by this task.
- Root removed its unused `/tmp/todus-local-ios-build`, `apps/web/build` and `/tmp/todus-local-server-bundle` outputs after checking for users. No dev server or browser was started. Dependencies installed in shared main remain for the outstanding checks and to keep main ready; there is no disposable worktree dependency copy.
- Root separated owned migration hunks from the pre-existing shared changes using an isolated index. The original crew feature and crew-specific migration deltas remain outside the owned snapshot until their ownership is resolved; see [the integration follow-up](../../../backlog/tasks/open/0487-save-crew-ai-migration-after-feature-ownership.md). Unrelated staged backlog moves and previous crew work must stay intact. Verification above covers the shared local working tree, not a newly checked-out release snapshot.

Implementation references: [shared policy](../../../apps/server/src/lib/ai-model-policy.ts), [compatibility bridge](../../../apps/server/src/lib/ai-chat-compat.ts), [provider guard](../../../apps/server/src/lib/ai-provider-fetch.ts), [continuation state](../../../apps/server/src/lib/ai-response-state.ts), [crew](../../../apps/server/src/lib/ai/crew.ts), [Tavily](../../../apps/server/src/lib/tavily-search.ts), [JEV](../../../apps/server/src/lib/jev-classifier.ts), [embeddings](../../../apps/server/src/lib/ai-embeddings.ts), [voice relay](../../../apps/server/src/lib/ai-voice-relay.ts).

## Spending and loop limits

The owner requested protection against credit overruns and loops. For the migrated provider paths, the local implementation applies app-wide hard ceilings of **USD 20 per UTC day and USD 50 per UTC month**. Configuration can lower these ceilings, not raise them. Staging binds the production guard namespace so it cannot obtain another USD50 allowance. The supported `wrangler dev --env local` profile fails closed because its independent storage cannot share that ledger; local verification uses mocks. Manually launching local Wrangler with staging/production flags and provider credentials is outside the supported profile and is not protected by that local-profile gate. Production must be prepared before staging can use this binding. The user's remaining credits are an additional admission constraint. Existing external Mem0 is not yet included, and pre-migration provider charges are not present in a fresh guard ledger. Reconcile those before claiming a cap on all AI services; see the release task below. These are safety ceilings, not permission to spend or run paid verification.

Each paid request reserves its conservative maximum before the provider call. The shared guard includes active reservations, at most two concurrent requests per user, a global concurrency limit, expiry recovery and once-only settlement. Pending liabilities carry across UTC day/month boundaries; settlement conservatively counts a boundary-spanning request in both affected periods. Per-user concurrency also survives a credits reset. Missing identity, credits or guard configuration fails closed. Actual cost is recorded when reliable usage is available; missing usage retains the conservative reservation. Media needs a separate complete liability bound rather than treating a short URL or compressed image as cheap text.

Credit settlement persists an immutable debit intent before contacting Autumn. The narrow debit helper pins the documented synchronous API 2.6.0 because the installed legacy SDK does not return deduction-period proof. A durable receipt plus a matching authoritative aggregate cache snapshot is required before reopening that user's allowance. A lost or ambiguous response keeps only that user blocked and is reconciled by exact event identity; it never triggers a second debit. Expired/older allowance snapshots cannot rewind the guard, and confirmed usage floors survive reversed confirmation order. Fresh financial source review found no further confirmed bypass after these repairs, and focused mocked checks passed. Account/API compatibility acceptance remains outstanding.

Text uses zero SDK retries, bounded context/output and bounded steps. The compatibility bridge generates one provider step per call; client/server loops remain bounded, and the research crew has its own limits. Budget/provider errors stop native execution before collected tools are run. Cancellation and failed generation must not be presented as successful completion.

Voice reserves each provider response (up to USD0.18944) and each explicitly admitted transcript (up to USD0.03) before starting that work. Automatic provider transcription is disabled. A USD0.001 preflight settles zero before upstream connection; the free plan's USD1 balance can use voice. Actual plus pending session liability cannot exceed USD5. Bounded PCM, turns, response output, context, configuration, queues and wall time constrain the total. Missing/inconsistent usage retains that call's conservative reservation, rather than an unverified refund.

Voice additionally limits a session to five minutes, 120 seconds of uploaded audio, 20 committed turns, 20 responses and 20 function calls; each response has a 512-token output cap. Configuration, text, frames and pending queues are bounded. A fixed model and admitted response creation prevent a client from selecting a more expensive model or bypassing the turn limits through automatic VAD responses. Images are explicitly unsupported in this voice protocol.

Recorded-audio transcription reserves up to USD 0.03 per admitted bounded request. Tavily basic reserves USD 0.008. JEV and embeddings reserve conservative input-token cost. No paid tests were run by the delegated builders.

Spending references: [admission/settlement](../../../apps/server/src/lib/ai-spend.ts), [ledger rules](../../../apps/server/src/lib/ai-budget-ledger.ts), [Durable Object guard](../../../apps/server/src/lib/ai-budget-guard.ts), [recorded audio](../../../apps/server/src/trpc/routes/ai/transcribeAudio.ts). These code limits still need end-to-end local acceptance and deployment configuration before they protect live traffic. Legacy voice/call handlers are not accepted merely because the new relay exists.

## Embedding cutover prerequisites

The checked-in Wrangler bindings now name the following new indexes. **Do not deploy this binding change against absent or empty indexes.** It would fail writes or hide historical summaries. Local and staging still share their staging indexes.

| Environments | Binding | New index | Shape |
|---|---|---|---|
| local, staging | `VECTORIZE` | `threads-vector-staging-embedding3-small-v2` | 1,024 dimensions, cosine |
| local, staging | `VECTORIZE_MESSAGE` | `messages-vector-staging-embedding3-small-v2` | 1,024 dimensions, cosine |
| production | `VECTORIZE` | `threads-vector-embedding3-small-v2` | 1,024 dimensions, cosine |
| production | `VECTORIZE_MESSAGE` | `messages-vector-embedding3-small-v2` | 1,024 dimensions, cosine |

Remote preparation requires separate owner authorization. No indexes or metadata indexes were created, no remote content was inspected and no reindexing was performed in this task.

1. Create all four new indexes in the correct Cloudflare account, with the shape above. Create string metadata indexes for `connection` and `thread` before insertion.
2. Configure the OpenAI key, spending guard and applicable budgets/credits in each environment.
3. Rebuild from saved thread/message `metadata.summary`, resolving `metadata.connection` to the mailbox owner for every paid embedding. Preserve IDs and metadata, including thread `lastMsg`. Recompute vectors; do not copy BGE numeric vectors or regenerate text summaries solely for this migration.
4. Use bounded batches and at most two paid requests per owner. Checkpoint and stop on a budget rejection. Missing owners, absent summaries and inputs over 8,192 UTF-8 bytes need explicit reconciliation, not silent truncation or a success count.
5. Verify eligible counts, Swedish/English retrieval, summary-by-ID reads and tenant metadata filters before cutover. Keep the old indexes intact for rollback. A new OpenAI writer must never target a BGE index.

The query embedding helper uses the same model/dimensions as the writers. It currently has no live callers; the old direct Vectorize query examples are commented out. Existing assistant inbox search is primarily provider search, while several summary paths read Vectorize metadata by ID. A complete search-flow upgrade is not claimed by the helper change.

References: [Wrangler bindings](../../../apps/server/wrangler.jsonc), [embedding writers](../../../apps/server/src/pipelines.effect.ts), [workflow callers](../../../apps/server/src/thread-workflow-utils/workflow-functions.ts). Operational command forms are documented by [Cloudflare](https://developers.cloudflare.com/vectorize/reference/wrangler-commands/); no remote command is authorized by this plan alone.

## Broader audit: confirmed source findings, separate from the migration

The owner also requested a broad production-use audit. The findings below are source-level evidence, not reproduced live failures. They do not authorize unrelated visible changes. Suggested product changes and repairs remain separate decisions; this plan does not claim they were fixed.

| Priority | Affected flow and evidence | Consequence / decision needed |
|---|---|---|
| P1 | [Normal web agent tools](../../../apps/server/src/routes/agent/tools.ts) expose email reads/sends and task reads despite persisted AI permission settings; task/calendar permission lookup failures default to allowed. | Privacy/action toggles can promise a restriction the execution path does not honor. Repair the established permission contract, with focused mocked execution checks. |
| P1 | [Mac AI actions](../../../apps/macos/TodusMac/Services/AI/MacAIChatService.swift) send email and perform destructive actions without the review step present on iPhone. | Decide the intended cross-platform action/confirmation policy before changing the UX. |
| P1 | [Recall webhook](../../../apps/server/src/routes/recall-webhook.ts) expects a custom body-only hex signature; Recall uses versioned `webhook-*`/legacy `svix-*` signatures. Missing secret currently permits processing. | Legitimate signed events can be rejected, while unsigned events can be accepted. A separate webhook verification repair is required. |
| P1 | [iOS chat stop/send](../../../apps/ios/Todus/Todus/Services/AI/AIChatService.swift) can admit a new turn before the cancelled stream's shared buffers/defer unwind. | Old cleanup can consume new tokens or unlock another send. Use generation-owned buffers or drain before reuse. |
| P1 | Native follow-ups in [iOS](../../../apps/ios/Todus/Todus/Services/AI/AIChatService.swift) and [Mac](../../../apps/macos/TodusMac/Services/AI/MacAIChatService.swift) rebuild plain history and omit attachments/mentions; [the route](../../../apps/server/src/routes/ai.ts) skips repeated enrichment on tool turns. | Image/resolved-context questions can lose their evidence after a tool call. Coordinate retained per-turn context across client/server without repeating paid research. |
| P1 | [Mac's main voice panel](../../../apps/macos/TodusMac/Views/Voice/MacVoiceChatPanel.swift) supplies no executable action tools, unlike its separate coordinator path. | “Add a task” cannot work in that panel. Decide whether to expose the existing approved action surface there. |
| P1 | Local-model settings advertise tool support, but [iOS](../../../apps/ios/Todus/Todus/Services/AI/AIChatService.swift) and [Mac](../../../apps/macos/TodusMac/Services/AI/MacAIChatService.swift) local chat send no tools and the MLX engines ignore tool-call events. | Local chat is text-only in practice. Decide whether to wire actions or correct the product claims; never silently cloud-fallback. |
| P1/P2 | [Meeting recap/Q&A](../../../apps/server/src/trpc/routes/meet.ts) and [auto recap](../../../apps/server/src/routes/recall-webhook.ts) use only the first 25k/30k transcript characters. | Later decisions or answers disappear from prompts. A bounded coverage/retrieval strategy is needed before claiming a complete meeting recap. |
| P2 | [Meeting JSON](../../../apps/server/src/trpc/routes/meet.ts) is parsed without enforcing a string summary and valid action array before storage. | Syntactically valid wrong-shaped output can fail storage/native decoding. Use one bounded response schema. |
| P2 | [Group AI](../../../apps/server/src/trpc/routes/groups.ts) catches provider/budget failure without a visible result or failure state. | The user's `@ai` message can remain unanswered. Agree where the existing credit/error state should appear before adding wording or message types. |
| P2 | [Reopened Mac chat](../../../apps/macos/TodusMac/Services/AI/MacAIChatService.swift) restores file names but no retrievable attachment bytes/URLs. | Retry can silently omit the saved file. It needs app-owned attachment persistence and missing-file handling. |
| P2 | Native step-limit fallback can display “Done” after lookup-only or failed tool rounds without answering. | Agree an honest unfinished-result state and copy before changing it. |
| P2 | Native task creation omits advertised `folderName`; iOS also omits requested `priority`. | A successful tool result can describe a task whose saved fields do not match the request. Verify and repair the existing field contract. |
| P2 | [Mac local recommender](../../../apps/macos/TodusMac/Services/AI/LocalModels/ModelRecommender.swift) uses OS version rather than actual Apple Intelligence availability and ignores its computed free-disk value in recommendations. | It can recommend unavailable/unsuitable models. Device/runtime eligibility needs verification. |

The crew's `threadId`/`id` mismatch was repaired as part of migration integration and is not listed as an open finding above. Media reservation, continuation-state replay, abandoned reservations, concurrency and debit races were also integration review concerns. Their source changes require final focused acceptance; this document does not convert those concerns into claims of live protection or complete repair of the broader audit.

## Remaining acceptance and release work

- Reuse the 69 passing unique focused tests and completed web/iOS/backend builds. These are partial local acceptance, not an all-AI production report. The Mac build, target-device journeys, release-snapshot integration and authorized provider/API checks remain. No remote CI or full suite is authorized by the migration request.
- Check the actual named flows and states: model selection/persistence, budget exhaustion, concurrent admission, cancellation, retries/tool continuations, crew search/read, label preview, voice interruption/tool batches, malformed transcription input and explicit local-mode isolation.
- Real provider availability, model behavior, mic/audio latency, costs and Swedish/English quality remain unverified. Any paid smoke test needs applicable owner authorization.
- Complete the embedding prerequisites before deployment; establish target-environment keys and guard bindings without exposing credentials.
- Upgrade and verify the local runtime before advertising Qwen3.5/Gemma4 support. Keep Recall as the meeting-bot service; the text-model migration does not replace its recording role.
- Triage the broader audit findings through the project's backlog/user-task workflow outside this document's edit scope. Do not treat their discovery as permission for unrelated product changes.
- Deploy only with separate authorization. No production change is claimed by this plan.

## Self-hosted Mem0 research: plan only, implementation deferred

**Owner decision, 22 October 2026:** use self-hosted Mem0 rather than a custom memory engine, but plan it first. The owner's subsequent “plan, do not build yet” instruction supersedes implementation work on this memory proposal. Hosting is undecided. No paid server, deployment, configuration, schema or engine change is authorized by this section. The existing AI model migration remains a separate approved task.

No `apps/memory/` service files were created during this research. The existing hosted memory store must remain unchanged until an explicit build decision and a verified migration. The items below are design proposals, not implemented interfaces or working infrastructure.

### Verified upstream facts

- The latest official Python package observed in [PyPI metadata](https://pypi.org/pypi/mem0ai/json) was **`mem0ai==2.2.1`**, published 25 September 2026. It requires Python 3.10 or later, below 4, and declares **Apache-2.0**. The exact wheel was inspected as source without installation or execution. Its SHA-256 is `fe91bb91ac8926231993a4aa58df00a60c6c74c709e6a338fe399500776eef4d`.
- Mem0 provides an official library and a self-hosted server. Its own server has database-backed users/API keys, its own JWT conventions and a shared configured memory/provider instance. A narrow adapter around the unchanged official library would likely be needed for Todus's delegated user JWT and per-request paid gateway credential. This is an integration adapter proposal, not a replacement memory algorithm.
- The inspected library supports pgvector, a persistent SQLite history path, configurable OpenAI-compatible LLM/embedding base URLs, and disabled reranking. Graph memory is not part of this OSS engine. Default telemetry is enabled, so a future deployment must explicitly disable it before importing Mem0.
- In 2.2.1, `add` accepts authoritative `user_id`; `search` and `get_all` require `filters={"user_id": ...}` rather than a top-level user argument. `add(infer=False)` stores supplied memories without LLM re-extraction, but still creates paid embeddings.
- The engine uses multi-string `embed_batch` calls for extracted facts and entity linking. It also has internal fallback attempts after a failed batch. A future integration must bound batches and prevent a rejected paid operation from causing more billable fallback attempts. Its default OpenAI SDK retries must also be disabled explicitly.
- The inspected upstream container references included Python 3.13.17 and pgvector `0.8.7-pg17-bookworm`. These are research candidates, not a resolved, tested or deployed dependency lock. No packages or container images were installed or started.

### Proposed integration boundary

Keep Mem0's extraction, deduplication, retrieval and storage engine intact. Use PostgreSQL/pgvector for vectors and persistent history storage. Keep optional graph/reranking services off. Do not supply raw OpenAI, OpenRouter or other paid provider keys to the memory service.

Every paid LLM/embedding call would go back through a Todus-controlled, credit-metered gateway. The proposed base path is `/api/internal/memory-ai/v1`, providing OpenAI-compatible `chat/completions` and `embeddings`. Proposed policy is Luna high for nonurgent extraction and `text-embedding-3-small`, 1,024 dimensions, for embeddings. Model, effort, credits and spending limits must remain enforced by Todus, not chosen from a request body.

The proposed short-lived credential contract is HS256 with `iss=todus`, `aud=todus-memory-service`, `purpose=memory`, authenticated `sub=userId`, and required `iat`/`exp` with a lifetime no greater than 120 seconds. A dedicated shared secret of at least 32 characters would be required. Validate the user on every service operation and gateway call; never trust body/query `user_id`, client filters or metadata as authority. Forward this bearer only to the configured Todus gateway. These names and routes remain a proposal after the plan-only decision; no memory gateway/client code is accepted by this plan.

A future adapter could preserve Todus's current endpoint/entry shapes:

| Operation | Proposed endpoint | Required scope |
|---|---|---|
| Add | `POST /v1/memories/` | JWT user, bounded user/assistant text and metadata, Mem0 inference |
| Search | `POST /v2/memories/search/` | JWT user, bounded query/top-k, no client-controlled cross-user filters |
| List | `POST /v2/memories/` | JWT user, preserve memory entries and explicit list limits |
| Erase | `DELETE /v1/memories/?user_id=...` | Supplied ID, if present, must match JWT user; remove that user's memories/history only |
| Import | `POST /v1/memories/import/` | JWT user, bounded `{legacy_id, memory, metadata?}` entries, Mem0 `infer=False` |

A possible isolation design uses a deterministic hashed per-user pgvector collection and per-user history file, with all names derived from the verified JWT subject. Evaluate its table/history overhead before choosing it over another properly isolated Mem0 deployment. Serialize per-user writes/imports using a database-backed lock so imports cannot duplicate after concurrent requests or restarts. Never expose global Mem0 reset/configuration/admin endpoints to normal users.

The proposed embedding gateway batch limit is 1–32 strings, at most 8,192 UTF-8 bytes per string and 32,768 bytes in aggregate. Preserve response index order and reject incomplete or duplicate indices. Preserve Mem0's `response_format={"type":"json_object"}` extraction semantics through the gateway and Responses bridge. Calls, body sizes, operation time, upstream retries and redirects also need fixed bounds. No credential, request text, memory content or upstream payload should enter logs. Default Mem0/provider logging and telemetry require explicit review.

### Migration and hosting prerequisites

Planning recommendation, researched 23 October 2026: start with one small EU VM for Mem0 and pgvector, with persistent volumes and an encrypted off-machine backup. Use API inference through Todus; do not size this machine to run an LLM. A 2-vCPU/4-GB VM is a starting estimate, not a measured capacity result. One machine is a single point of failure, so memory failure must let normal chat continue using the existing cache.

- **Preferred cost candidate: Hetzner CX23 in Helsinki or Germany.** Its [official page](https://www.hetzner.com/cloud/cost-optimized/) lists 2 vCPUs, 4 GB RAM, 40 GB storage and a monthly server-price cap, but currently reports the offer unavailable and does not expose a usable live price in the fetched page. Obtain an available EU quote including VAT, address and backup costs before proposing a paid order. This would need our own OS updates, monitoring and restore checks.
- **Simpler deployment candidate: Railway.** Its [pricing](https://railway.com/pricing) has a USD5 minimum including USD5 usage. RAM alone at the published per-second rate is about USD10/GB over 30 days, with CPU, storage and egress extra. It is easier to operate, but USD5 is not a realistic promise for a continuously running Mem0 plus database. Measure a bounded local workload before selecting a resource/spending limit.
- **Alternative: Fly Machines.** The [published pricing](https://fly.io/pricing/) lists a 2-GB shared preset at USD17.55/month, before volumes and traffic; region-specific quotes and smaller-CPU/custom-RAM options need checking. Its listed managed Postgres starts at USD38/month, so that combination is a poor initial cost fit. Running pgvector ourselves on a volume restores the same database maintenance responsibility as a VM.

No host is selected. Hosting and backups are a separate recurring infrastructure cost, not included in the owner's USD50/month model/search ceiling. Do not add a paid host or an automatic scaling rule under this plan-only decision.

1. Decide the hosting location, ongoing cost ceiling, data region, database/persistent-volume ownership, TLS/network access and backups. There is no selected or paid host.
2. After an explicit build decision, prepare pinned dependencies/images and the narrow authenticated adapter if the official server cannot meet the delegation contract. Validate isolation, failure/cancellation, no raw-provider egress and normal Todus budget admission with mocked checks before any paid operation.
3. Prepare a bounded export/import plan from the existing store. Import existing memory text through Mem0 `infer=False`; do not re-extract it from conversations. Preserve the source ID in reserved metadata and check it under the verified user's scope before inserting. A rerun after a crash or timeout must skip already imported source IDs deterministically.
4. Export, imports and their embedding calls remain unperformed. Creating an import tool does not authorize running it. Keep the source store and existing client path intact until count/entry/isolation verification and an approved cutover. Migration must not delete source memories.
5. Verify erasure covers vector records, entity links and persistent history for the authenticated user, without affecting other users. Verify restore/backup handling and choose retention deliberately.
6. Only then seek the separate authorization needed for hosting, paid migration smoke tests and deployment. This section does not authorize those actions.

Official research sources: [OSS overview](https://docs.mem0.ai/open-source/overview), [configuration](https://docs.mem0.ai/open-source/configuration), [exact Python release](https://pypi.org/project/mem0ai/2.2.1/), [upstream server](https://github.com/mem0ai/mem0/blob/main/server/main.py), [upstream authentication](https://github.com/mem0ai/mem0/blob/main/server/auth.py), [license](https://github.com/mem0ai/mem0/blob/main/LICENSE). The wheel source takes precedence over newer `main` examples for the pinned release.

## Primary references

The approved report and builders consulted these sources on 22 October 2026. They describe provider capabilities and configuration, not observed Todus performance.

- [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol), [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna), [Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview).
- [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search), [JEV models](https://docs.typesafe.ai/models), [JEV System One API](https://docs.typesafe.ai/api/system-one).
- [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings), [Vectorize index configuration](https://developers.cloudflare.com/vectorize/best-practices/create-indexes/).
- [Realtime model](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini), [realtime conversation protocol](https://developers.openai.com/api/docs/guides/realtime-conversations), [mini-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe).
- [Pinned MLX model registry](https://raw.githubusercontent.com/ml-explore/mlx-swift-examples/9bff95ca5f0b9e8c021acc4d71a2bbe4a7441631/Libraries/MLXLLM/LLMModelFactory.swift), [Recall webhook authentication](https://docs.recall.ai/docs/authenticating-requests-from-recallai).
