---
id: 0346
title: 'Gmail-style keys on Mac, steady threads and a safe Gmail push path'
status: unreleased
category: Changed
tags: [macos, ios, server, mail]
---

The macOS inbox now answers Gmail-style keys while no text field has focus: j and k
move through the list, e archives and opens the next thread, r replies and a replies
to all. Archive and Delete from the reading pane or the row menu move on to the next
thread instead of closing the pane. Holding e does not archive a run of threads.

On macOS and iOS the AI chips, summary card and its actions now sit below the
messages. They load after the thread and used to push the text down while reading.

Before Gmail push delivery is enabled: a 404 from Gmail (expired history cursor or a
permanently deleted thread) is now recognised, because gaxios leaves `.code` unset and
the driver replaced it with `UNKNOWN_ERROR`; an expired cursor stalled push for that
account. The push endpoint now requires a verified token for the Pub/Sub service
account and still lets Pub/Sub retry when Google's token check is unavailable. AI
thread workflows (auto-drafts written to Gmail, summaries, vectorizing, labels) on
pushed mail now need `THREAD_AI_AUTOMATION=true`; staging keeps it, production does not
set it yet.

Evidence: both native apps built and the production server bundle passed a wrangler
dry run from a clean copy of HEAD plus these changes. An independent review ran and
its findings were applied. No device or live push test ran before deploy.
