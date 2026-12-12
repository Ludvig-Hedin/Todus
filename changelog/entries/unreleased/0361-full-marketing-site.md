---
id: 0361
title: "A full marketing site in our own style"
status: unreleased
category: Feature
release_date: 2026-12-12
tags: [web, server, marketing, beta]
files: [apps/web/components/home/landing.tsx, apps/web/components/marketing, apps/web/app/(site), apps/web/app/routes.ts, apps/server/src/trpc/routes/contact.ts, scripts/marketing-screens]
---

todus.app is a real website again, with our own look, words and pictures: a longer homepage plus
`/features`, `/apps`, `/open-source`, `/about`, `/faq` and `/contact`. Terms and privacy use the
same frame. It still says private beta, invite only and under construction, and it is still closed
to search engines.

- Every screen on the site is the real app (web, and iPhone in the simulator) with invented
  content. `scripts/marketing-screens/` makes them again: `capture.mjs`, then `build-images.mjs`.
- The text was checked against the code and production settings. Automatic summaries, automatic
  labels and meeting notes are not working in production, so the site does not promise them. The
  FAQ and the privacy policy now say that emails you send are used to learn your writing style.
- `/contact` sends to the `CONTACT_EMAIL` Wrangler secret. It limits each visitor to 5 messages an
  hour and everyone together to 50 a day, and says so when a message could not be delivered.
- In the mail view the "Summary" box and "Copy summary" button are hidden when there is no summary,
  instead of showing an empty box.

Deploy order: server, then `CONTACT_EMAIL`, then web.

Released 2026-12-12: server `1f5dfc84`, web `eeac7456`. Checked live: all nine pages answer 200 with
`noindex`, looked at on desktop and phone in light and dark, and a real form message was delivered.

The release check also found and repaired two older production faults:

- Upstash had deleted the idle free Redis database, so settings, connections, labels and the form
  failed for everyone. A new free one (`todus-redis-live`, eu-central-1) is in `REDIS_URL` and
  `REDIS_TOKEN`.
- `todus.app` was missing in Resend, so no email could be sent, sign-in codes included. It was added
  again and the existing DNS records passed. See backlog 0493 for what keeps this from returning.
