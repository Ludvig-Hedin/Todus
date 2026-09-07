# Notion Mail replacement: web readiness, 7 September 2026

## Verdict

Not ready for the CEO's only mailbox yet. Code repairs and local UI evidence are
useful, but they do not prove real Gmail delivery, calendar writes, sync recovery,
or AI label quality. The release gate and a controlled provider acceptance run must
pass before a switch. No push or deployment is included in this work.

The target cutover is **before 22 September 2026**. Save the Notion-only material by
**21 September**. Gmail messages remain in Gmail; custom views do not transfer.
Notion provides export for drafts, scheduled mail, snippets and AI label instructions.
Snippet attachments need separate downloads. See the
[official shutdown instructions](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next).
There is no evidence-based ready date until the provider checks below pass.

This assessment follows the [web/native comparison](web-parity-2026-09-06.md).
Only web and its shared backend were changed by this task. Native source was a
reference, not a claim of native runtime verification.

## Fit for the agency

The primary need is a reliable Gmail client with useful sorting and reply help.
The safest initial rule set adds labels and keeps uncertain mail in Inbox. Existing
`to respond`, `billing`, `meeting` and `promotion` rules cover response, finance,
scheduling and much routine noise. Client work can use the existing rule editor.
A label is a suggestion, not a reason to delete or silently archive a message.

The boss should be able to scan urgent work, read every layout, reply from the right
address, see whether sending succeeded, and manage meetings without leaving work
in an unclear state. Extra task/document features help only after those basics pass.

## Feature comparison

“Present” means source exists. It does not mean Gmail-scale reliability was measured.
Notion reference groups are linked below the table so each feature can be checked.

| Capability                                         | Notion Mail                               | Todus web after this work                                              | Assessment                                                            |
| -------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Gmail / Workspace account                          | Supported                                 | Existing Google connection                                             | Present; live auth/sync unverified                                    |
| Multiple accounts                                  | Separate account switching                | Unified list plus account-pinned reads and actions                     | Useful advantage in design; cross-account live checks required        |
| Send-as aliases                                    | Supported                                 | Alias picker for the actual sending account                            | Present; removed misleading cross-account From choices                |
| Inbox, archive, spam, bin, unread, star, important | Standard actions                          | Provider-first Gmail label actions; permanent thread delete            | Repaired; provider acceptance required                                |
| Full mail search                                   | Search and filters                        | Gmail raw all-mail search, paging and retry                            | Repaired; Outlook search still limited                                |
| Bulk actions                                       | Supported                                 | Selected-account routing, partial failure recovery                     | Repaired                                                              |
| Rich compose / attachments / CC / BCC              | Supported                                 | Existing Tiptap compose and attachments                                | Present; real attachment round trip unverified                        |
| Draft saving                                       | Supported                                 | Full-form revision tracking and serialized saves                       | Repaired; close waits for successful save                             |
| Reply / reply all / forward                        | Supported                                 | Subject fallback and preserved failed reply                            | Repaired; provider threading acceptance required                      |
| Signatures                                         | Supported                                 | Synced account plain-text signature plus optional Todus footer         | Added web sync; per-alias/rich signatures remain partial                    |
| Undo Send                                          | Supported                                 | Atomic pending-only cancellation, user-bound recovery                  | Repaired; cancellation race needs live proof                          |
| Send later                                         | Supported                                 | Durable operation identity, queue scheduling and visible Outbox        | Repaired; long-delay and failure recovery proof required              |
| Delivery status                                    | Standard mailbox state                    | Pending, Sending, Sent, Cancelled, Check delivery                      | Clearer explicit uncertain-send state; not proof of recipient receipt |
| Snooze                                             | Supported                                 | Wake metadata before hiding; scheduled return to Inbox                 | Repaired; cron/provider run unverified                                |
| Message HTML                                       | Email reader                              | Scriptless isolated frame, blocked remote images, retry and plain text | Repaired; representative real MIME corpus still required              |
| Automatic labels                                   | Natural-language rules                    | Saved rules now drive pipeline; approved labels only; additive         | Core available; quality not benchmarked                               |
| Label preview on examples                          | Supported                                 | Same classifier on a bounded reviewed batch                            | Added; live AI quality still needs evaluation                                                               |
| Apply rules to chosen past-mail window             | Supported                                 | Search/date/page selection, up to 20 reviewed threads per batch          | Added with pause/resume/retry; no whole-mailbox background job                             |
| Learn from manual corrections                      | Supported                                 | Todus manual removals block later auto re-adds on that thread           | Correction preservation added; generalized learning still missing                                                               |
| Saved views / custom properties                    | Rich filters, grouping and sorting        | Owned exact-query views, folders and filtered People grouping           | Added core views; arbitrary properties/sort remain partial                             |
| Noise control                                      | Views and inbox routing                   | Conservative labels and existing Gmail spam handling                   | Keeps uncertain mail visible; no claim of learned routing             |
| AI reply writing                                   | Draft and quick reply help                | Existing previews and separate user Send action                        | Present; reply quality needs real examples                            |
| Snippets / templates                               | Named slash snippets with reusable fields | Searchable templates insert at cursor, retain filled fields            | Partial; named slash shortcut parity absent                           |
| Notion page context                                | AI can use linked Notion context          | Todus docs/tasks context differs                                       | Not a direct replacement                                              |
| Mail meeting scheduling                            | Availability and booking workflow         | Selected-calendar availability inserted into compose or reply         | Added with fresh recheck; public booking links missing                 |
| Calendar day/week/month/year/agenda                | Calendar integration                      | Existing views, corrected ranges and multi-day spans                   | Present; source and local UI evidence                                 |
| Secondary calendars / account identity             | Calendar integration                      | Per-account discovery and writes                                       | Repaired                                                              |
| Guests and RSVP                                    | Standard calendar need                    | Guest list edits, notifications, self RSVP, conflict checks            | Added; real invite/update/cancel unverified                           |
| Recurring meetings                                 | Calendar provider support                 | Instance edits retain occurrence identity                              | Partial; full-series controls and alias RSVP not provided             |
| Calendar failure recovery                          | Expected                                  | Partial reads stay visible; failed write editor stays open             | Repaired                                                              |
| Tasks, docs, meetings                              | Adjacent Notion products                  | Unified Todus surfaces with task/email links                           | Broader integrated scope; first audit covers UI fixes                 |
| Offline / restart recovery                         | Product-dependent                         | Cached reads, save guards, durable send identity                       | No guarantee of unsaved draft survival after forced process loss      |
| Notifications                                      | Account/view/VIP controls                 | Existing notification settings                                         | Not proven equivalent; provider push and permission tests needed      |
| Migration                                          | Export from retiring product              | Gmail account reuse; no Notion export importer                         | Manual Notion-only transfer remains                                   |

Notion sources: [accounts and setup](https://www.notion.com/help/get-started-with-notion-mail),
[compose and snippets](https://www.notion.com/help/compose-an-email),
[views and properties](https://www.notion.com/help/views-groups-filters-and-properties),
[AI labels and replies](https://www.notion.com/help/use-notion-ai-with-notion-mail),
[meeting scheduling](https://www.notion.com/help/schedule-meetings-with-notion-mail).

## What reviews tell us

The useful pattern is less time sorting an inbox, not a claim that AI never makes
mistakes. A [Tom's Guide hands-on review](https://www.tomsguide.com/ai/i-ditched-gmail-for-notion-mail-for-3-weeks-heres-what-its-like-to-use-ai-powered-email)
describes the appeal of AI sorting. User reports also describe inconsistent label
assignment and product bugs: [Notion user discussion](https://www.reddit.com/r/Notion/comments/1pxis6w/notion_mail_users_is_it_buggy_for_you_does_the_ai/)
and [label reliability discussion](https://www.reddit.com/r/Notion/comments/1l7yuyj/).
These are anecdotes, not measured error rates. We should measure missed important
mail and bad suggestions against the boss's real workflow instead of copying claims.

## Repairs and why they matter

### Sending and saved work

- A rejected `mail.send` keeps the compose text and recipients. Replies rethrow failure.
- Draft saves track every field, wait for in-flight saves and protect newer edits.
- Close and draft switches use the same save guard. A failed save keeps the editor open.
- A pinned reply dock survives reader and viewport changes. Account, message, files and
  reply mode stay with that session. Keyboard transitions save before marking mail read.
- Each draft session reads a fresh provider copy, then freezes its initial snapshot while
  editing. An old cached copy cannot replace current text or hide a failed provider read.
- One compose Sheet replaces the blank full-screen parent Dialog that blocked Send.
- Saved draft send attempts use a deterministic user/account/draft identity across tabs.
- A fixed per-account Durable Object records send state before provider I/O. A duplicate
  queue delivery cannot invoke the provider again. Storage transactions contain no
  provider calls. See [Cloudflare storage guidance](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).
- A provider timeout is uncertain. It becomes Check delivery and never triggers a blind
  resend. Outbox shows the account, subject, recipients, time and state. Pending sends
  can be cancelled or requeued. Legacy scheduled payloads gain the same guard.
- Send status records retain metadata. Pending/uncertain payloads remain available;
  sent payloads are removed. This needs a retention policy before wider rollout.

### Mailbox identity and sync

- Web thread identity includes its account. Backend scope resolution validates ownership,
  rejects mixed-account inputs, and passes raw provider IDs to the driver.
- Account-specific readers cover replies, attachments, labels and Undo. Bulk operations
  group by account and keep partial failures visible. Custom labels reject mixed accounts.
- Saved folder links keep raw mail IDs plus account metadata. A conflicting bookmark
  refuses to overwrite another account's link. Native bookmark readers are unchanged.
- Query persistence and in-memory caches separate signed-in users. Undo storage binds
  both user and restore token. Unowned legacy local storage is never restored.
- Gmail label modifications now reach Gmail before local state. Incoming provider history
  bypasses that outbound path to prevent a feedback loop.
- Permanent deletion uses Google's thread endpoint before local cleanup. Message-level
  deletion semantics stay unchanged. See [Google thread deletion](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/delete).

- History pagination finishes before the saved sync point moves. Any failed mail update
  leaves that retry point intact. Current Gmail snapshots replace unordered label replay.
- Expired history triggers bounded, resumable recovery without dropping the local cache.
  Recovery checks cached mail against Gmail and removes only confirmed missing threads.
  A baseline cursor catches changes during the scan. See [Gmail sync requirements](https://developers.google.com/workspace/gmail/api/guides/sync)
  and [history pagination](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list).
- A failed attachment fetch rejects the whole file response and offers Retry. Partial
  downloads are no longer presented as a complete attachment list.

- Mail sockets now stay active in the mail shell while AI is closed. Chat shares the
  default account socket. Updates invalidate both inbox query types and account-owned
  readers; mismatched account payloads are ignored.
- Agent HTTP and socket requests require a fresh session and database ownership of the
  named account. Supplied browser origins are checked. Shared anonymous agents are
  refused, and invalid MCP requests no longer log authentication headers.

### Smart mail and appearance

- The rule editor now controls the actual auto-label workflow. Bad rule data fails visibly.
- Model output must use the configured custom-label names. System/destructive labels are
  rejected. Existing manual labels and Inbox remain intact.
- Templates insert at the cursor instead of replacing draft text and filled recipients.
- Signatures escape user text and append only at Send, preventing repeated autosave copies.
- Message styles live inside a scriptless frame. Remote image permission stays per message.
  Loading and failure states replace blank content. Plain text remains a recovery path.
- Renaming semantic spacing aliases fixes the global `max-w-xl` collision that reduced
  dialog width to 24 pixels. Normal Tailwind container widths work again.

### Calendar

- Busy calendars no longer silently stop at 250 total events. Partial failures and bounded
  page limits appear in the UI while successful calendars remain visible.
- Multi-day/all-day/overnight events appear on every overlapping visible day.
- Invalid local dates, including spring DST gaps, are refused. Failed writes keep the form.
- Guest edits merge against fresh provider state with ETag conflict checks. RSVP changes
  only the authenticated attendee. Web guest changes send calendar notifications.
- A clicked recurring occurrence retains its instance ID. A series master is rejected by
  the occurrence-only path instead of silently changing every meeting.

## Proof and acceptance

Source reviews are independent of implementation. Local screenshots use the real web
bundle with intercepted sample API data, not a real Gmail or Calendar account. No real
email, deletion, invitation or AI request was sent. No standalone test, lint, typecheck
or production build was run. The existing dev plugin emits its own diagnostics; those
are not a clean release gate. No push/deploy or exact deployed SHA is claimed.

### Local browser results, 7 September

The browser used one sample Google account with intercepted tRPC responses. Desktop
was 1440 x 1000; phone was 375 x 812. These checks exercise the real frontend.
They do not execute the backend, provider delivery, AI classification or sync queues.

| Check | Observed result | Screenshot |
| --- | --- | --- |
| Read a fixed-width HTML message | Message stays inside its frame; nested review link opens correctly; no page overflow | [Desktop](assets/notion-mail-2026-09-07/mail-desktop-final.png), [phone](assets/notion-mail-2026-09-07/mail-mobile-final.png) |
| Send rejected by API | Subject, body and saved draft remain open | [Rejected send](assets/notion-mail-2026-09-07/send-failure-final.png) |
| Save rejected, then retry close | Error keeps changes; retry closes the editor; reopening restores changed subject and body | [Failed save](assets/notion-mail-2026-09-07/draft-save-failure-final.png), [restored phone draft](assets/notion-mail-2026-09-07/compose-mobile-final.png) |
| Unrelated compose draft ID, then Reply | Reply uses the clicked sender with an empty body, not the unrelated draft | Local browser interaction |
| Explicit reply draft with a file and alias | Saved body, attachment and sender alias restored | Local browser interaction |
| Corrupt draft attachment | Error and Retry shown; no editable form mounts | [Phone file error](assets/notion-mail-2026-09-07/draft-file-error-mobile-final.png) |
| Failed reply save, then thread or Calendar navigation | Original reply, account and file remain available | [Desktop](assets/notion-mail-2026-09-07/reply-save-failed-desktop-final.png), [phone](assets/notion-mail-2026-09-07/reply-save-failed-mobile-final.png) |
| Failed autosave waits for action | One request after 6.5 seconds; editing permits one more attempt; Retry saves the body, file and alias | Browser request counts and visible save state |
| Two thread choices while a save is pending | Latest target wins; one save retains the file | Local browser interaction |
| Main compose opened above a failed-save reply | Closing the new compose leaves the original reply intact | Local browser interaction |
| Draft changed in another client, then reopened | Fresh provider text replaces the prior session's saved text | Local intercepted provider response |
| Fresh draft read fails | No editable form mounts from an old cached copy | Local browser interaction |
| Browser Back would leave the app with an unsaved reply | Browser asks before leaving; cancelling retains the reply | Local browser interaction |
| Prefilled message sent without editing | A draft is saved first; rejected send preserves the prefilled content | Browser interaction, no provider write |
| Close a prefilled draft, then New email | Mailto fields clear; the next subject and body are empty; navigation has no false unload prompt | Browser interaction |
| Mobile navigation to compose | Sidebar closes; subject field accepts input; one compose dialog remains after animation | Browser interaction |
| Attachment fetch fails, then Retry succeeds | A visible error replaces a partial file list; Retry restores the file | [Attachment load error](assets/notion-mail-2026-09-07/attachment-load-failed-final.png) |
| Default account switch with pending reply | Failure blocks the switch; success saves the original alias and file, then opens the new default socket | Local intercepted provider and socket checks |
| Incoming socket event with AI closed | Inbox refetches; another account cannot refresh the open reader; mismatched payload is ignored | Intercepted WebSocket frames and API request counts |
| Open AI with live mail connected | No additional socket is opened | Intercepted WebSocket connection count |
| Auto-label rules | Full-width readable form on a phone | [Rules](assets/notion-mail-2026-09-07/auto-label-mobile-final.png) |
| Pending and uncertain sends | Clear status and bounded dialog; uncertain delivery instructs checking Sent | [Outbox](assets/notion-mail-2026-09-07/outbox-mobile-final.png) |
| Calendar create rejected | Title and guests remain in the form with a visible error | [Calendar](assets/notion-mail-2026-09-07/calendar-failure-mobile-final.png) |

The screenshot loop fixed an invisible nested compose overlay, a composer mounted
inside closed mobile navigation, cramped message actions and an unstyled Outbox.
Closing clears mailto fields, and New email starts a separate compose session.
The Reply-To parser import was changed to its supported CommonJS import shape after
a real startup failure. Browser warnings from existing editor extensions remain;
this run does not claim a clean console or a passing release gate.

The draft follow-up gives replies a separate identity from standalone compose.
Failed autosaves stop repeating the same request and show Retry save. Floating
buttons stay hidden while a pinned reply remains open, including after URL changes.
It also preserves provider sender/thread/reply headers, parses comma-separated
addresses correctly, and restores every saved attachment before editing. Google
Drafts fetch errors are visible. Unsupported MIME, charset or inline-image limits
can prevent opening a draft; its provider copy remains intact. This is a known
compatibility limit, not a guarantee that every Gmail draft opens.

Additional source repairs cover bounded nested MIME inline images, safe unresolved
image fallback, inline attachment downloads, alias-aware Reply-To recipients,
account-owned smart reply queues and custom-label mapping between mailboxes.
A missing mailbox or label mapping is surfaced rather than showing an apparently
complete empty result. These backend and cross-account behaviors still need the
provider checks below.

Before the CEO switches, prove these on a dedicated Google test account:

- Check unauthenticated, expired-session and wrong-account HTTP/socket requests are
  refused. Confirm normal owned-account connections and logout cleanup.
- Recover an expired history cursor and an interrupted multi-page sync. Confirm external
  archive/delete/label changes and new mail appear with the AI panel closed.


1. Send, reply, reply-all and forward with plain text, HTML, CC/BCC, aliases and attachments.
   Confirm recipient receipt, Sent copy, correct headers and no duplicate delivery.
2. Retry the same saved draft from two tabs. Interrupt a response after sending starts.
   Confirm one provider attempt and an honest uncertain state where proof is unavailable.
3. Cancel before and during queue start. Cancel an old scheduled job. Confirm the app never
   restores a send as cancelled after delivery begins.
4. Save with only recipient, subject or attachment changes. Edit during a slow save. Close,
   reopen, switch accounts and reload. Confirm no message is silently replaced or lost.
5. Read nested MIME, inline images, fixed-width newsletters, dark mail, long URLs and tables.
   Check phone/desktop, blocked remote images, keyboard links and text fallback.
6. Archive/read/star/label/delete in Todus and Gmail. Confirm two-way sync and reconnect,
   expired watch recovery, snooze wake and correct account handling.
7. Review representative client, finance, team, scheduling and newsletter messages.
   Score incorrect labels and every important message left unnoticed. AI must not hide mail.
8. Create/update/cancel a meeting with guests. RSVP from an invitee. Check notification mail,
   recurring occurrence boundaries, two-account calendars, conflicts and Stockholm DST.
9. Run the repository's combined release gate on a stable committed SHA, then deploy the
   reviewed backend and web together and repeat the authenticated critical paths.

## Remaining product gaps

Generalized correction learning, arbitrary custom properties/sort, public
booking links, named slash snippets and Notion-context import
remain distinct missing features. Default-account Drafts,
native bookmark account handling and limited alias RSVP need clear product expectations.
These are not hidden behind a “ready” label.

Owner decision at the release boundary: designate the Google acceptance account and
permit test mail/calendar writes plus the reviewed release route. The code and evidence
should be concrete before that request. The boss's mailbox must not be the test fixture.


## Availability insertion, September 7

The composer now offers meeting times from selected Google calendars. It reads every
selected calendar, uses the chosen settings timezone, and offers weekday slots from
09:00 to 17:00 for 15, 30, 45 or 60 minutes over the next 7 or 14 days. These defaults
are explicit. Up to five selected times are checked again and inserted as text at the
original cursor only if the draft and signed-in owner still match. No event is booked.

Unknown accounts, missing tokens, incomplete discovery pages, missing free/busy
calendars, provider errors and invalid busy intervals fail visibly. The source review
caught the shared dialog's opt-in panel styling; the new dialog now uses it.

Intercepted browser evidence: two selected times preserved existing reply text and
inserted the timezone; initial selection and insertion caused two free/busy reads.
A new busy interval refused insertion and left the draft unchanged. A provider error
showed an error with no suggested times. Changing meeting length cleared the prior
selection. A draft edit made while the picker was open refused insertion and preserved
the edit. The 375 px dialog had no horizontal overflow. These are fake-provider UI
checks, not evidence of a Google request or a real booking. Source tests were added
for complete-result checks, half-open overlaps, work hours and Stockholm clock changes;
they were not run under the shared-machine rule.

Screenshots: [desktop picker](assets/notion-mail-2026-09-07/calendar-availability-desktop.png)
and [phone conflict](assets/notion-mail-2026-09-07/calendar-availability-conflict-mobile.png).


## Reviewed labels and saved mail views, September 7

Auto label has separate future-rule and past-mail panels. The optional agency examples
add Clients, Team, Finance, Scheduling and Reading as editable drafts without replacing
existing names or saving rules. The preview uses the same classifier as incoming mail.
Users choose up to 20 threads from selection or paged Gmail search with date limits,
review matched labels and choose exactly which matches to apply. No-match and failed
items stay visible. The stored rules/results are fixed for the batch. Progress lasts
24 hours; processing needs the panel open, and close/pause stops after the current item.

Fake-provider browser checks previewed two threads without an approval or rule-save
request. One matched and one did not. Applying one selected match sent one approval
and processed only that thread. Agency examples stayed unsaved. The 375 px panel had
no horizontal overflow. This proves UI requests and state, not model quality or Gmail
writes. The preview footer now says Close; Save rules belongs only to the future-rule
panel, so the two actions are distinct.

Saved views replace the unreachable global saved-search screen. Each view stores an
owned Gmail account, exact query, supported folder, optional Inbox labels and Threads
or People display. People groups only the currently loaded matching threads, with
explicit pagination. Invalid or unavailable ownership/settings stop the view and its
bulk selection instead of falling back to a different inbox. Reads no longer erase
stored settings when a field fails validation.

The browser created and edited a view for the second account. Requests used that exact
account and query. People mode grouped the two loaded matches and drilling into one
sender showed only that sender's matching row. It made no unfiltered sender-list call.
The screenshot pass also found a shared select portal below the dialog overlay. Raising
that portal above the dialog fixed normal pointer selection of the mailbox.

Screenshots: [label preview](assets/notion-mail-2026-09-07/label-preview-desktop.png)
and [phone apply progress](assets/notion-mail-2026-09-07/label-apply-mobile.png).


### Manual correction preservation

A custom label removed through Todus is remembered by its stable Gmail label ID for
that account and thread. The preference is recorded only after the provider accepts
the change. Later automatic suggestions cannot re-add it. Explicit manual Add clears
the preference; reviewed Apply may override it without erasing it. All three provider
write paths share a per-thread queue. Label IDs take precedence over lookalike names.

Renames keep the ID preference. A deleted and recreated label has a new ID and no old
preference. An unchanged rule with the old renamed name may create a new label. Gmail
UI removals are not recorded by this path. This is source-reviewed correction
preservation, not a claim that the model learns preferences across other messages.
Focused tests were written but not run. No real provider mutation was performed.


### Synced signatures and protected settings

Per-account web signatures now have explicit server Save and browser import. A saved
empty value means no personal signature. Existing browser-only text remains active
for its verified owned mailbox until a server entry replaces it. Compose waits for a
fresh settings read and cache restore before using a signature; errors offer Retry
signature or explicit Signature off. Dirty settings text survives failed saves/refetch.

Dedicated signature and saved-view writes change only their own JSON fields. Generic
settings writes atomically preserve the current database values for both fields,
avoiding erasure from another tab's old full-settings snapshot. There is no new table.
This atomic SQL behavior was source-reviewed, not executed against a database here.

The browser showed the existing local signature as Browser only. A failed save kept
edited text and an error. Retry stored the intended account value. Saving an empty
signature stored an explicit empty entry and retained the old local text for optional
import. The 375 px settings page and settled confirmation toast fit the screen.
[Phone screenshot](assets/notion-mail-2026-09-07/synced-signatures-mobile.png).


### Bulk controls and list layout

The existing Select all component had no caller. It is now visible and stays mounted,
with keyboard and pointer input. Full matching selection uses the same saved query,
folder and account as the list. In the browser, both the page and full-selection request
used the second account and `is:unread has:attachment`. The full-selection request added
only paging size, not a broader filter. Missing-view checks made no list request,
disabled selection and hid the account-specific Auto label action.

Selected threads now expose Archive, Trash, read/unread and label actions with the
existing Undo and partial-failure handling. Labels require one selected account and
say so when selection spans accounts. Draft IDs cannot enter normal thread actions.
A pending action disables repeated input. Reply-save preflight protects an open draft.

The old list height ignored the header. At 1440 by 1000 pixels, the visible panel ended
at y=996 but the scroll surface ended at y=1132, clipping its last 136 pixels. The layout
now assigns the remaining height below the header to the list. Saved-view details also
use a full text row, with buttons below, for readable phone widths.


### Final smart-mail browser pass, 7 September

The saved-view manager saved an edited name and People display through the dedicated
settings endpoint. A reload used the changed server query, `subject:decision`, on
the second account. An unavailable view disabled selection and made no fallback inbox
visible. One shared fresh read protects persisted view definitions. Ordinary background
account reads keep an accepted selection; changed definitions, ownership and errors
still invalidate its scope. This fixes a browser-found Select all reset.

Bulk Archive followed by Undo made no mail mutation request. A rejected Mark read
request kept both selected messages and showed the provider error. Explicit Add label
then sent both raw thread IDs and the stable label ID to the second account only. The
label appeared in both rows after the fake response.
[Phone bulk controls](assets/notion-mail-2026-09-07/bulk-actions-mobile.png).

An 80-message list now reaches its last row inside the desktop panel. Phone scroll
space puts the final row above the floating controls. The last title ended at y=633.5
in a 375 by 812 viewport; the assistant control began at y=748. Neither layout had
horizontal page overflow. Desktop row actions stay inside their own row and appear
on hover or keyboard focus. Phone status icons and draft discard remain available.
The final pass also found that stripping fractional seconds removed the UTC suffix
from message dates. Passing the full timestamp fixes the two-hour difference between
Threads and People in the Stockholm fixture. The final browser retake showed 12:13 PM
in both displays.
[Desktop list](assets/notion-mail-2026-09-07/mail-list-last-row-desktop.png),
[phone list](assets/notion-mail-2026-09-07/mail-list-last-row-mobile.png),
[unavailable view](assets/notion-mail-2026-09-07/saved-view-unavailable-mobile.png).

A saved empty signature suppressed the old browser signature in a fresh composer.
A server signature containing literal HTML characters stayed plain text in the fake
send payload. The chosen account, sender alias and attachment survived that failed send.

All of these browser requests used intercepted fixtures. This proves the UI and
request boundaries, not real Google delivery, AI quality or database behavior. Pure
regression tests were authored and source-reviewed but not run. The combined release
gate, authenticated Google acceptance and cutover permission remain required.
