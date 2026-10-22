---
id: 0005
title: "Create the native Google OAuth client and redirect URIs"
status: open
priority: P1
area: auth
source: "MANUAL_INPUTS_GUIDE.md §2 checklist (unchecked)"
created: 2026-07-25
---

Unchecked in the manual-inputs checklist. Native Google sign-in uses `ASWebAuthenticationSession` → backend OAuth → `/api/auth/mobile-token` → `todus://auth-callback`, so the OAuth client has to allow both the backend origin and the deep-link callback.

- [ ] Create/confirm the Google OAuth client for the native redirect strategy in Google Cloud Console
- [ ] Add the authorised redirect URIs and JavaScript origins for the environment you are wiring (production `todus.app` / `api.todus.app`, or the staging hosts if staging is still in use)
- [ ] Confirm every origin you added is also listed in `trustedOrigins` in `apps/server/src/lib/auth.ts` — that list is hardcoded and does not read from env
- [ ] Sign in with Google from a device build and confirm the callback lands

Note: `MANUAL_INPUTS_GUIDE.md` still describes the retired `apps/native` Expo app; use it for the Google/Apple console steps only, not for repo paths.

2026-10-23: Google sign-in and Gmail connect failed in production with Google's
"Error 401: deleted_client". The client production used (project 357022522784) was deleted in
Google Cloud. The agent set production `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` to the
client from the local `.dev.vars` (project 404281338…), which is alive and already accepts
`https://api.todus.app/api/auth/callback/google`. Checked: the server now returns that client,
Google shows its sign-in page instead of an error, and Google's token endpoint accepts the
secret (a fake code returns `invalid_grant`, not `invalid_client`). Still open: a real sign-in
from a device, and whether that project's consent screen is in Testing (then only listed test
users can sign in) or published.
