# Native readiness and Notion Mail replacement

Date: 2026-09-06. Scope: native SwiftUI iOS and macOS only.

## Verdict

**Not ready to replace Notion Mail today. No defensible delivery date yet.**
Both apps have the main work areas, but they are not at full feature parity.
Neither an error-free claim nor an impeccable UI claim is supported by evidence.
Do not make either app the boss's sole mail client yet.

Notion confirms shutdown on September 22, 2026. September 21 is the last day to
save Notion-only data. Existing received and sent mail stays in Gmail.
[Official shutdown notice](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next).

Recommend a go/no-go review on September 18, leaving three days for fallback and
exports. This is an acceptance cutoff, not a promised ship date. A one-account
pilot has less scope than replacing every Notion Mail workflow. The owner has
not yet confirmed that narrower scope.

## Evidence boundary

This is a source and contract audit of the shared working tree, with independent
reviews of the fixes. The starting commit was `fcbea82c`. Other sessions have
uncommitted native and backend changes; their features are not counted as shipped
by this task. No web code was changed by this task. Backend code was read to trace
native requests.

No native build, test, lint, live send, auth session, delivery check or new device
screenshot ran. The owner's global machine rule prohibits ordinary sessions from
starting checks without a specific request. No simulator was booted and no current
Todus app was open. Old parity images showed a web sign-in screen, not current
native screens. Source presence means implemented, not verified in use.

## Direct feature comparison

Notion columns describe its documented product capability. They do not assert
that its iPhone app exposes every desktop setting. Todus columns describe source
behavior in the reviewed native apps.

| Feature | Notion Mail | Todus iOS | Todus macOS | Assessment |
|---|---|---|---|---|
| Gmail / Google Workspace | Supported | Connection and mail APIs | Connection and mail APIs | Core present; live sync unverified |
| Several accounts | Separate account switching | Account chips do not scope mail fetches | From picker does not select provider credentials | Critical gap |
| Aliases | Supported | No verified alias inventory | No verified alias inventory | Gap |
| Inbox, threads, archive, read, star, trash, spam | Standard mail actions | Present | Present | Source parity, not delivery proof |
| Search | Mail search and filters | Server query plus local display | Server matches previously discarded by local filter; fixed | Mac bug repaired; broad search acceptance pending |
| Reply / Reply all | Present | Reply-To and RFC threading repaired | Same repair on both send paths | Source parity improved |
| Compose formatting | Rich block composer | Native markdown toolbar | Native markdown toolbar | Partial, no Notion block/slash parity |
| Files in outgoing mail | Present | Existing file payload path | Broken attachment schema repaired | Round-trip proof still required |
| Forward original files | Expected mail workflow; not independently tested here | Original body only | Original body only | Todus gap |
| Draft recovery | Notion drafts; export needed at shutdown | Local snapshots, files retained | Atomic user-scoped snapshots include file bytes | No unified draft list or cross-device handoff |
| Signatures | Uses Gmail signatures | One active local signature, manually inserted | Local per-account signature store | Native behavior differs |
| Reusable snippets | Reusable compose content | No standard-composer snippet picker found | No standard-composer snippet picker found | Gap |
| Scheduled send | Date, time and timezone controls | Backend support has no native compose control | Same | Gap |
| Undo send | Requires independent client acceptance comparison | Backend queue has no native undo affordance | Same | Todus gap |
| Snooze / reminders | Email reminder and snooze workflows | Local reminder sheet, no native mail.snooze call | Local reminder sheet, no native mail.snooze call | Reminder is not inbox snooze |
| Custom views, groups and properties | User-defined inbox organization | Fixed folders/categories/labels | Fixed folders/categories/labels | Material gap |
| AI labeling rules | Preview and save rules for incoming mail | No native rule editor | No native rule editor | Material gap even if backend code exists |
| AI writing | Draft and reply assistance with Notion context | Chat assistance and copy/seed flows | More direct reply assistance | Partial; external context is different |
| Availability and booking link in email | Notion Calendar integration | Not in composer | Not in composer | Material gap for a manager |
| New-mail notifications | Account, view and sender controls | Notification helper has no delivery caller | Same | Release blocker |
| Offline continuity | Not assessed from official sources | Disk summaries; bodies mainly memory | Mail caches mainly memory | No proven offline outbox or durable full mailbox |
| Shared / delegated agency mailbox | Not established by reviewed official docs | No assignment or collision workflow | Same | Owner requirement needed; no invented Notion advantage |
| Tasks, docs, meetings and voice in the same app | Separate from Notion Mail inbox scope | Dedicated native surfaces | Dedicated native surfaces | Todus has broader scope, not proven better reliability |

Sources for the comparison:
[accounts, aliases and sync](https://www.notion.com/help/get-started-with-notion-mail),
[compose and snippets](https://www.notion.com/help/compose-an-email),
[views and properties](https://www.notion.com/en-gb/help/views-groups-filters-and-properties),
[AI labeling and writing](https://www.notion.com/help/use-notion-ai-with-notion-mail),
[meeting availability](https://www.notion.com/help/schedule-meetings-with-notion-mail),
[notification controls](https://www.notion.com/help/customize-notifications-in-notion-mail).

## Native parity and UI assessment

| Area | Shared capability | Difference or risk |
|---|---|---|
| Mail | Read, compose, reply, bulk actions, reminders | Account routing, drafts and alerts remain incomplete |
| Tasks | Lists, boards, capture, detail, reminders | iOS checkbox hit target repaired; full keyboard and text-size pass pending |
| Calendar | Apple events and Google read integration | iOS Google event tap lacks the Mac read-only detail flow; Google editing absent |
| Docs | Workspaces, list, editor, AI insertion | Mac title/body writes needed ordering and reopen protection |
| Meetings | List, search, detail, sync | Mac empty and retry flows now retain filters; both suppress stale responses |
| AI / voice | Chat and voice services | Controls and draft integration differ; real provider behavior unverified |
| Design | Shared documented palette, spacing and motion intent | No current side-by-side device evidence; cannot certify contrast, layout or consistency |
| Accessibility | Native controls and labels | Fixed calendar font sizes remain; VoiceOver, text scaling and keyboard checks pending |

An agency founder must find old client decisions, reply with the correct identity,
keep proposal files intact, receive urgent mail away from the desk, and resume work
on the phone. The current routing, notification and draft gaps interrupt those
core tasks. Added task/docs features do not compensate for losing that trust.

## Repairs made in this pass

1. Both mail models preserve Reply-To, RFC Message-ID and References. Replies no
   longer use the provider resource ID as the internet message header. Reply-all
   removes duplicate and known owned recipients.
2. iOS stops delayed autosave after successful send, restores once, saves sender
   and file references, and retains shared files when a compose closes or changes.
3. macOS maps attachments to the actual server schema and rejects unreadable bytes.
   The generic saved-draft HTML contract is preserved. Standard compose renders
   markdown before it enters that service.
4. macOS keeps draft text, recipients, sender and owned file bytes together in an
   atomic user-scoped file. Send/discard guards stop stale saves. Explicit new
   seeds are isolated from the previous draft so client files cannot leak into a
   new message. Legacy unscoped snapshots are retained without assigning an owner.
5. macOS search respects server operator/body matches, accepts genuine empty
   results, carries the active query through paging/retry/refresh, and blocks old
   reconciliation work from replacing a newer query.
6. Both meeting services reject stale list responses. Mac retry retains filters;
   filtered-empty results offer Clear filters; Reduce Motion stops rotation.
7. macOS doc saves use ordered title/body snapshots with close/reopen coordination.
   Failed snapshots remain retryable during this app session, but do not yet
   survive app termination.
8. The iOS task checkbox has a 44-point hit area. Google calendar copy now states
   its read behavior. Mac read-only calendar events no longer offer Edit.

The previous local commit `fcbea82c` separately fixed send-success validation,
Mac attachment retry identity, iOS meeting empty search, docs workspace retry,
and Mac calendar write permission/all-day/date-range handling. Neither commit
has device or production proof from this session.

## Remaining release gaps and source pointers

| Priority | Gap and impact | Code evidence / required work |
|---|---|---|
| P0 | Selected account is not the provider account. Wrong identity or failed send is possible. | `mail.send` uses `ctx.activeConnection` in `apps/server/src/trpc/routes/mail.ts`; `getActiveConnection` selects default/first in `src/lib/server-utils.ts`. Native services pass From text, not an owned connection selector. Route list/detail/actions/send and cache identities together. Do not fix by changing a global default per request. |
| P0 | New mail does not reach the user reliably outside the inbox. | `NotificationService.scheduleNewEmailNotification` and `MacNotificationService.scheduleNewEmailNotification` have no native call sites. No remote notification registration found. Inbox polling is not background push. Needs native registration plus delivery infrastructure and device proof. |
| P1 | Saved work cannot reliably move across devices or all compose entry points. | Native composer snapshot keys are not a draft index. Seeded drafts lack a general reopen UI. Ordinary compose does not feed the SwiftData offline outbox. Build explicit draft list/recovery and server draft handoff. |
| P1 | Forward loses original attachments. | `EmailComposeView` and `MacEmailComposeView` forwarding initializers construct quoted text only. Fetch and own original file bytes before sending, expose failures. |
| P1 | Schedule, undo and true snooze lack native controls. | Backend `mail.send` schedule/undo response and snooze routes are not consumed by native compose/thread flows. Define visible queue and cancellation state. |
| P1 | Custom views, rules, snippets and scheduling links may be required. | No native editors/compose controls found. Owner must identify daily dependencies before choosing implementation scope. |
| P1 | Google calendar management differs from Apple calendar management. | Native Google services fetch events; Mac uses read-only detail, iOS tap refuses editing. Needs explicit product scope before provider write work. |
| P1 | Failed document saves and mail attachments need real recovery proof. | Exercise queued saves, relaunch, disk errors and network failures on the exact build. No local snapshot constitutes remote durability proof. |
| P2 | Native polish is not certified. | Audit compact/large windows, large text, VoiceOver, keyboard-only operation, light/dark mode, long subjects, empty/error/loading states. Existing parity screenshots are unusable for this. |
| P2 | Additional integration holes | Mac assistant `attach_to_draft` returns success without attaching in `MacAssistantPanel`; iOS notifications drop related IDs; some calendar type sizes are fixed. These dirty shared files were not changed by this task. |

The engineering follow-up is tracked in backlog item 0481. Existing account-chip
item 0053 and device task 0010 also apply. No broad fallback or product downgrade
has been silently approved.

## Acceptance before daily use

These are required checks, not passed checks. Record exact SHA, build number,
backend target and account scope for each run.

- [ ] Build both current native targets under the protected machine workflow.
- [ ] Sign in, renew an expired session, sign out, switch user; prove no old mail,
      files or drafts appear under the next user.
- [ ] For every required account, receive a message, find it on both devices,
      reply with Reply-To/CC/BCC, and verify sender identity plus threading in Gmail.
- [ ] Send PDF, image, zero-byte and same-name files. Confirm received bytes.
      Forward the original files. Retry a dropped connection without duplicates.
- [ ] Close/relaunch an ordinary and seeded draft, including files-only content.
      A new client message must never inherit another client's files or recipients.
- [ ] Search `from:`, dates, attachment filters and body-only terms. Test empty
      results, paging, clearing, folder change and slow out-of-order responses.
- [ ] Receive urgent mail while iPhone is locked and Mac app is in the background.
      Open the alert to the correct account and thread.
- [ ] Save title and body, close/reopen immediately, retry a failed save and switch
      docs. Confirm the latest content on the server and the other device.
- [ ] Exercise Apple and required Google calendar changes, multi-day/all-day events,
      read-only calendars and Stockholm daylight-saving boundaries.
- [ ] Use both apps for the boss's actual approved workflow with a recoverable
      mailbox. Complete the visual/accessibility checklist above.

## Deadline and owner decisions

Export Notion drafts and scheduled messages to Gmail. Save snippets and AI label
instructions; manually download snippet files. Record custom views and reminders
for recreation because those do not transfer. This does not require adopting
Todus before it passes acceptance.
[Notion migration instructions](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next).

Pending answers:

1. Which Notion Mail functions does the boss use every day? Include the number of
   Google accounts, aliases or shared/delegated inboxes, snippets, rules, snooze,
   scheduled send and booking links. These decide the release scope.
2. Authorize protected native builds/device checks and name a dedicated mailbox
   that may send test messages. No customer mail or production migration is
   authorized by this audit request.

No claim of readiness by September 22 is justified until the required scope is
known, critical gaps are closed and exact-build acceptance passes.
