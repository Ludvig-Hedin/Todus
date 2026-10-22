---
id: 0351
title: "iOS login follows three focused pages with automatic code submission"
status: unreleased
category: Changed
tags: [ios, auth]
---

Rebuilt the login screen around the owner's three reference screenshots, with Todus colors and branding. The welcome page offers Google, Apple and Continue with email. The email page keeps its inline arrow above the keyboard. The next page shows six circular code slots and verifies automatically after the sixth digit.

Background taps no longer dismiss either keyboard. Native navigation supplies smooth page changes and interactive swipe-back, preserving the email on return. The reference layout replaces the former guest/legal footer and extra OTP actions; users can return to Email to request a new code.

Local verification (2026-10-22): the app builds, and the focused simulator UI journey passes against a loopback-only auth fixture. It checks background-tap keyboard retention, delayed-send back navigation, saved email, interactive edge swipe, rejected-code focus, no submission at five digits, one submission per six-digit entry, and arrival in the real app shell. Three simulator screenshots were saved for visual review. Live email delivery and social providers were not retested.
