---
id: 0352
title: "Mac app icon no longer looks cropped in the Dock"
status: unreleased
category: Fixed
tags: [macos, design]
---

The Mac icon was a full white square with the Todus mark stretched to 95% of it. macOS treats that as legacy art and squeezes it into its own tile, so the mark looked oversized and clipped next to other apps. The icon now follows Apple's macOS grid: an 824px rounded white tile with transparent margin and a soft shadow, holding the mark at the same proportions as the iPhone icon. The generator script was updated so future icon changes keep this shape.

Local verification (2026-10-22): the asset catalog compiles to `AppIcon.icns`, and a preview on a dark background showed the full mark inside the tile. Not yet checked in the Dock on a fresh build.
