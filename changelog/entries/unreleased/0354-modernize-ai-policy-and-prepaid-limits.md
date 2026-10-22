---
id: 0354
title: "Unify AI model policy and add prepaid spending limits"
status: unreleased
category: Changed
tags: [ai, web, ios, macos, server, billing]
---

Local, unreleased implementation aligns cloud choices across web, iPhone and Mac: GPT-6 Luna with low or high reasoning, Claude Haiku5.5 medium and GPT-6.1 Sol low. Task routing replaces older fixed text models. Tavily basic replaces Perplexity, JEV remains an opt-in shadow classifier, and new embedding vectors target separate model-specific indexes.

Paid text, search, embeddings, transcription and realtime calls reserve a conservative cost before provider admission. The shared guard enforces per-user credits plus USD20 per UTC day and USD50 per UTC month, concurrency/rate limits, cancellation, bounded retries/steps, expiry recovery and idempotent settlement. Existing external Mem0 is outside this new guard; self-hosting is plan-only under the owner's later instruction. These changes are not proof of a total live-provider cap or production acceptance.

Native provider errors stop tools before execution, local choices remain local, and Ollama discovery can run before the first switch. Web/native realtime use the same backend relay. Separate indexes/reindexing, target-device checks and authorized live acceptance remain prerequisites. See the canonical AI modernization plan for exact check results, limits and audit findings.
