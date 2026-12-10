---
id: 0360
title: "Private beta: new accounts are invite only"
status: unreleased
category: Security
release_date: 2026-12-10
tags: [server, auth, beta]
files: [apps/server/src/lib/invite-only.ts, apps/server/src/lib/auth.ts, apps/server/src/main.ts, apps/server/wrangler.jsonc, apps/web/app/(auth)/todus/login/page.tsx]
---

Todus is in a private beta, so production now only creates new accounts for invited emails.
Everyone who already has an account signs in exactly as before; the gate only runs when a
brand-new user row is about to be created.

It is on when the `TODUS_INVITE_ONLY` var is `"true"` (production only in `wrangler.jsonc`).
The invite list is the `TODUS_INVITED_EMAILS` Wrangler secret (comma-separated emails, or
`@domain` for a whole domain), kept out of this open-source repo. To invite someone:
`wrangler secret put TODUS_INVITED_EMAILS --env production` with the full updated list.

Every Better Auth sign-up path (Google, Apple, email code, email and password) is gated through
`databaseHooks.user.create.before`. The native email-code route
(`/api/auth/native-email-otp/verify`) inserts users directly, so it checks the list itself and
returns 403 with a message the iOS and macOS apps show. The web sign-in page shows a clear
"you need an invite" message when a Google or Apple sign-up is refused. Note: an invitee who
picks Apple "Hide My Email" gets a relay address that must be added to the list separately.

Release note (2026-12-10): production `todus-server-v1-production` was still on the code before
d7eee58d (AI policy change, which needs new `*-embedding3-small-v2` Vectorize indexes that do not
exist yet). To ship only this gate, the backend was deployed from d7eee58d^ plus this commit and
the already-live queue limits from 1d85609e (version 6ecea5f8). d7eee58d remains unreleased.
Verified live: a new email/password sign-up returns 403 with the invite message; Google sign-in
still starts normally. The web app (`todus-production`) was deployed from 9cded8d1.
