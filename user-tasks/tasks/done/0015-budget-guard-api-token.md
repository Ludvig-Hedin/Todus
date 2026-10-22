---
id: 0015
title: 'Create the API token the Cloudflare budget guard runs with'
status: done
priority: P0
area: infra
source: 'Budget guard build, 2026-10-22'
created: 2026-10-22
---

The budget guard (`apps/budget-guard`) cannot run until it has its own Cloudflare API token.
The server deploy waits for it.

- [x] Create an account-owned API token named `todus-budget-guard` with: Account Analytics Read,
      Workers Scripts Edit, Queues Edit, Workers Routes Edit, Zone Read. Prefilled form:
      https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22account_analytics%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22queues%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_routes%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&name=todus-budget-guard
- [x] Store it: in Terminal run
      `cd ~/Programming/personal/mail/apps/budget-guard && npx -y wrangler@4.152.0 secret put CF_API_TOKEN`
      and paste the token when asked (it is not shown).
- [ ] After the agent deploys the guard and sends a test alert: find "Budget guard test alert"
      in Gmail (check Spam) and mark it "Not spam".
- [ ] Optional: in R2 → Manage API tokens, confirm there are no R2 API tokens. The guard
      cannot cut R2 access that goes around Workers.

Then the agent deploys the guard, proves the token on a throwaway Worker with
`selfTestScript`, and deploys the server.

2026-10-23: done. The owner stored the token. The agent deployed `todus-budget-guard`
(version 34f62906) and ran `selfTestScript` on a throwaway canary with the owner's token: all five
cuts succeeded with no errors (detach domain, workers.dev, crons, queue pause, code swap). The test
alert reported `ok: true`; whether it landed in Spam is unchecked. Canary deleted afterwards.
