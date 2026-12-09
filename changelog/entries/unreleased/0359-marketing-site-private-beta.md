---
id: 0359
title: "Marketing site: private beta page, Zero leftovers removed, noindex"
status: unreleased
category: Changed
release_date: 2026-12-09
tags: [web, marketing, seo, branding]
files: [apps/web/components/home/landing.tsx, apps/web/components/navigation.tsx, apps/web/components/home/footer.tsx, apps/web/app/routes.ts, apps/web/app/root.tsx, apps/web/lib/site-config.ts, apps/web/react-router.config.ts, apps/web/public]
---

The public site was still the Zero (mail0) template: a fake inbox with other people's names and
photos (including the owner's face as a sender avatar), a "Backed by Y Combinator" badge, Zero's
pixel logo as the iPhone and app icon, Zero's share image, and Zero's Dub referral tracker
(`refer: mail0.com`) on every page.

The homepage is now one short page in the house website style: "Todus is under construction, in
a private beta, invite only, and open source", with Sign in and View the code. Navigation and
footer were rebuilt to match; Privacy and Terms stay and use the same bar. The old marketing pages
(about, pricing, faq, contact, downloads, blog, compare, hr, contributors, `/home`) and their Zero
images were removed; `public/_redirects` sends their URLs to `/`. They can be restored from git
history before this commit.

Search: every page now sends `noindex, nofollow` (robots meta in `app/root.tsx` plus an
`X-Robots-Tag` header from the `_headers` plugin in `apps/web/vite.config.ts`). `robots.txt` still allows crawling so search engines
can see the noindex and drop listed pages; the sitemap was removed. The description, keywords and
structured data no longer claim a free plan or YC backing.

Icons: favicon (16/32/48 ICO plus SVG and 96/192 PNG), the Apple touch icon, the PWA icons and
`brand-logo.png` are regenerated from the Todus mark with even padding, so the mark is no longer
cropped and Google has a 48px-multiple icon to show. New `og.png` shows the Todus logo.

Inside the app: Settings → Billing "Upgrade" now opens the in-app pricing dialog instead of the
removed `/pricing` page, and `/pricing` links from the Mac app and emails redirect to
`/settings/billing`. The welcome dialog lost its Zero pictures and clips (text only for now) and
the hidden Zero inbox picture on the sign-in pages was removed. Remaining in-app Zero leftovers
(the upgrade dialog's design) are tracked in backlog 0490.
