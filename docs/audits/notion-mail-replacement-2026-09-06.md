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
| Signatures                                         | Supported                                 | Account-specific plain-text signature plus optional Todus footer       | Present; web signature is device-local, not synced                    |
| Undo Send                                          | Supported                                 | Atomic pending-only cancellation, user-bound recovery                  | Repaired; cancellation race needs live proof                          |
| Send later                                         | Supported                                 | Durable operation identity, queue scheduling and visible Outbox        | Repaired; long-delay and failure recovery proof required              |
| Delivery status                                    | Standard mailbox state                    | Pending, Sending, Sent, Cancelled, Check delivery                      | Clearer explicit uncertain-send state; not proof of recipient receipt |
| Snooze                                             | Supported                                 | Wake metadata before hiding; scheduled return to Inbox                 | Repaired; cron/provider run unverified                                |
| Message HTML                                       | Email reader                              | Scriptless isolated frame, blocked remote images, retry and plain text | Repaired; representative real MIME corpus still required              |
| Automatic labels                                   | Natural-language rules                    | Saved rules now drive pipeline; approved labels only; additive         | Core available; quality not benchmarked                               |
| Label preview on examples                          | Supported                                 | No sample preview before saving rules                                  | Missing                                                               |
| Apply rules to chosen past-mail window             | Supported                                 | Rules apply to new/updated processing                                  | Missing dedicated historical relabel flow                             |
| Learn from manual corrections                      | Supported                                 | Manual labels preserved; no correction-learning guarantee              | Missing                                                               |
| Saved views / custom properties                    | Rich filters, grouping and sorting        | Label category presets and sender grouping                             | Partial; not arbitrary Notion view parity                             |
| Noise control                                      | Views and inbox routing                   | Conservative labels and existing Gmail spam handling                   | Keeps uncertain mail visible; no claim of learned routing             |
| AI reply writing                                   | Draft and quick reply help                | Existing previews and separate user Send action                        | Present; reply quality needs real examples                            |
| Snippets / templates                               | Named slash snippets with reusable fields | Searchable templates insert at cursor, retain filled fields            | Partial; named slash shortcut parity absent                           |
| Notion page context                                | AI can use linked Notion context          | Todus docs/tasks context differs                                       | Not a direct replacement                                              |
| Mail meeting scheduling                            | Availability and booking workflow         | Calendar navigation and event creation                                 | Partial; availability insertion/booking links missing                 |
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
| Prefilled message sent without editing | A draft is saved first; rejected send preserves the prefilled content | Browser interaction, no provider write |
| Close a prefilled draft, then New email | Mailto fields clear; the next subject and body are empty; navigation has no false unload prompt | Browser interaction |
| Mobile navigation to compose | Sidebar closes; subject field accepts input; one compose dialog remains after animation | Browser interaction |
| Auto-label rules | Full-width readable form on a phone | [Rules](assets/notion-mail-2026-09-07/auto-label-mobile-final.png) |
| Pending and uncertain sends | Clear status and bounded dialog; uncertain delivery instructs checking Sent | [Outbox](assets/notion-mail-2026-09-07/outbox-mobile-final.png) |
| Calendar create rejected | Title and guests remain in the form with a visible error | [Calendar](assets/notion-mail-2026-09-07/calendar-failure-mobile-final.png) |

The screenshot loop fixed an invisible nested compose overlay, a composer mounted
inside closed mobile navigation, cramped message actions and an unstyled Outbox.
Closing clears mailto fields, and New email starts a separate compose session.
The Reply-To parser import was changed to its supported CommonJS import shape after
a real startup failure. Browser warnings from existing editor extensions remain;
this run does not claim a clean console or a passing release gate.

Additional source repairs cover bounded nested MIME inline images, safe unresolved
image fallback, inline attachment downloads, alias-aware Reply-To recipients,
account-owned smart reply queues and custom-label mapping between mailboxes.
A missing mailbox or label mapping is surfaced rather than showing an apparently
complete empty result. These backend and cross-account behaviors still need the
provider checks below.

Before the CEO switches, prove these on a dedicated Google test account:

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

Notion's historical relabel preview, correction learning, arbitrary custom views,
availability insertion, booking links, named slash snippets and Notion-context import
remain distinct missing features. Device-local signatures, default-account Drafts,
native bookmark account handling and limited alias RSVP need clear product expectations.
These are not hidden behind a “ready” label.

Owner decision at the release boundary: designate the Google acceptance account and
permit test mail/calendar writes plus the reviewed release route. The code and evidence
should be concrete before that request. The boss's mailbox must not be the test fixture.
