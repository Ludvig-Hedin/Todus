---
id: 0348
title: "iOS login waits for session validation and sends codes from the email field"
status: unreleased
category: Fixed
tags: [ios, auth]
---

iOS keeps its branded loading screen visible until the saved session has been checked, avoiding a flash of the app before login. Expired saved sessions return quietly to login. Valid sessions and temporary offline access keep their existing behavior.

The email field now has a trailing arrow in place of the separate Send code button. Tapping the arrow and submitting from the keyboard share validation, loading state and resend cooldown.

Local verification (2026-10-22): guarded iOS simulator build and all 18 AuthServiceTests passed. Login arrow and absence of the expired-session banner were visually checked in the simulator. Live code delivery was not retested.
