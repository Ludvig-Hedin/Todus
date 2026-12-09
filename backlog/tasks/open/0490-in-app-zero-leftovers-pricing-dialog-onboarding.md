---
id: 0490
title: Replace the last Zero (mail0) leftovers inside the signed-in web app
status: open
priority: P2
tags: [web, branding, billing]
files:
  - apps/web/components/ui/pricing-dialog.tsx
  - apps/web/components/pricing/pricing-card.tsx
  - apps/web/components/pricing/comparision.tsx
  - apps/web/components/settings/settings-card.tsx
  - apps/web/components/onboarding.tsx
  - apps/macos/TodusMac/Views/Settings/MacSettingsView.swift
  - apps/macos/TodusMac/Views/AI/MacAssistantPanel.swift
  - apps/macos/TodusMac/Views/Settings/MacAISettingsView.swift
  - apps/server/src/lib/react-emails/email-sequences.tsx
  - packages/shared/src/index.ts
created: 2026-12-09
source: Marketing site private-beta overhaul (changelog 0359), reviewer findings
---

The public site no longer uses Zero material (changelog 0359). A few things inside the
signed-in app still do:

- **Upgrade popup** (`pricing-dialog.tsx`) is Zero's design: pixel art (`/small-pixel.png`,
  `/pricing-gradient.png`, `/zap.svg`), a hard-coded $20/month price and a `pro-example`
  product id. Settings → Billing → Upgrade now opens it (the public `/pricing` page is gone).
  Rebuild it in the app's own style with the real plans from
  `apps/server/src/lib/ai/model-pricing.ts`. Price and copy are an owner decision.
- `pricing-card.tsx` and `comparision.tsx` look unused now that `/pricing` is removed; delete
  them with their images (`mail-pixel.svg`, `lock.svg`, `purple-zap.svg`) once confirmed.
- **SettingsCard renders a `PricingDialog` per card**, so pages with several cards stack
  several copies of the dialog when `?pricingDialog=true`. Render it once per page/layout.
- **Welcome dialog** (`onboarding.tsx`) lost its Zero pictures and clips and is text only.
  Add real Todus screenshots or recordings (`media` field) when the product is ready.
- **Outside links to removed pages**: the Mac upgrade buttons and the Pro email sequence link
  `todus.app/pricing` (redirects to `/settings/billing`), and the Mac "Experiment notes"
  button links `todus.app/blog/ai-email-assistant-guide` (redirects to `/`). Point them at
  real destinations. `packages/shared/src/index.ts` still lists `/about`, `/pricing`,
  `/contributors`, `/hr` as web screens (parity metadata only).
