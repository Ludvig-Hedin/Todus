# Frontend (`apps/web`)

> Code-derived from `apps/web/app/routes.ts`, `package.json`, `vite.config.ts`, `react-router.config.ts`, `wrangler.jsonc`. Package: `@zero/web`. Last verified: 2026-06-13.
>
> ⚠️ `apps/mail` (`@zero/mail`) is the **legacy read-only archive** — never edit it. All frontend work is in `apps/web`.

## Stack

| Concern | Tech | Version |
|---|---|---|
| Framework | React Router v7 | `^7.6.1` |
| Bundler | Vite | `^6.3.5` |
| Rendering | **`ssr: false`** (client-rendered SPA) + build-time `prerender` of public marketing pages | `react-router.config.ts` |
| Runtime | Cloudflare Workers (SPA assets via `@cloudflare/vite-plugin`) | — |
| Styling | Tailwind CSS v4 (CSS-first `@theme` in `app/globals.css`) + shadcn/ui-derived (`components.json`, lucide) | `4.1.11` |
| State | Jotai + TanStack Query | `2.12.1` / `^5.74.4` |
| Rich text | Tiptap (+ `novel`) | `2.23.0` |
| i18n | Paraglide JS (`messages/` → `paraglide/`) | `2.1.0` |
| API | tRPC client via `@trpc/tanstack-react-query` → `apps/server` | catalog |
| Auth | Better Auth client (`lib/auth-client.ts` → `signIn`/`signUp`/`signOut`/`useSession`) | catalog |
| React | React 19 (+ **React Compiler** via `babel-plugin-react-compiler`) | 19 |
| Lint | oxlint (runs in the Vite build via `vite-plugin-oxlint`) | `1.6.0` |
| Other | `motion`, `next-themes`, `sonner`, `cmdk`, `nuqs`, `@dnd-kit`, `recharts`, `posthog-js`, `@sentry/react-router`, `agents`/`partysocket`, `@elevenlabs/react` | — |

> **Not SSR.** `react-router.config.ts` sets `ssr: false`. Public marketing pages get static HTML via `prerender: [...]` for SEO; authenticated routes (`/mail`, `/settings`) are pure client-side.

## Routes (`app/routes.ts`)

**Marketing / public:** `/`, `/home`, `/about`, `/terms`, `/pricing`, `/privacy`, `/downloads`, `/contact`, `/faq`, `/hr`, `/compare/:competitor`, `/blog`, `/blog/:slug`, `/share/:slug`, `/g/:token`

**Auth:** `/login`, `/signup`

**Mail product** (`/mail` layout): `/mail` (inbox), `/mail/home`, `/mail/tasks`, `/mail/calendar`, `/mail/search`, `/mail/create`, `/mail/compose`, `/mail/meetings`, `/mail/meetings/:meetingId`, `/mail/docs`, `/mail/docs/:docId`, `/mail/under-construction/:path`, `/mail/:folder` (catch-all folder, declared last)

**Settings** (`/settings` layout): index, `appearance`, `connections`, `danger-zone`, `general`, `labels`, `categories`, `signatures`, `notifications`, `privacy`, `security`, `shortcuts`, `sharing`, `meetings`, `ai`, `local-models`, `billing`, `calendars`, **`about`**, `design-system`, `/*` (splat → `[...settings]`)

**Dev / resource:** `/developer`, `/api/mailto-handler` (registers the app as a `mailto:` handler), root `/*` → not-found.

## Environment

Vite prefix `VITE_PUBLIC_*` (plus a few `VITE_*`). `vite.config.ts` statically `define`s `VITE_PUBLIC_BACKEND_URL` / `APP_URL` / `APP_NAME` with prod fallbacks (`https://api.todus.app` / `https://todus.app` / `Todus`); per-env values in `wrangler.jsonc`.

Referenced: `VITE_PUBLIC_BACKEND_URL`, `VITE_PUBLIC_APP_URL`, `VITE_PUBLIC_APP_NAME`, `VITE_PUBLIC_SERVER_URL`, `VITE_PUBLIC_APPLE_WEB_ENABLED`, `VITE_PUBLIC_ELEVENLABS_AGENT_ID`, `VITE_PUBLIC_IMAGE_API_URL`, `VITE_PUBLIC_IMAGE_PROXY`, `VITE_PUBLIC_PHONE_NUMBER`, `VITE_PUBLIC_POSTHOG_HOST`, `VITE_PUBLIC_POSTHOG_KEY`, `VITE_PUBLIC_PARITY_AUTH_BYPASS` (dev-only), `VITE_TODUS_ALLOWLISTED_EMAILS` (developer/design-system allowlist — `lib/developer-access.ts`).

## Dev / build / deploy

```bash
bun dev          # apps/web + backend (react-router dev --port 3000); proxies /api,/sse,/agents → :8787
bun go           # docker DB + apps/web + backend (full local stack)

bun run --filter=@zero/web build    # react-router build → build/client/
bun run --filter=@zero/web deploy   # wrangler deploy  ← use this to ship apps/web
```

⚠️ Root `bun build:frontend` / `bun deploy:frontend` still target the **legacy** `@zero/mail`. Ship the active app with the `--filter=@zero/web` commands above. Wrangler app name is `todus` (envs `todus-local` / `-staging` / `-production`); SPA serving via `assets.not_found_handling: single-page-application`.

## Design system

Web tokens live in `apps/web/app/globals.css` (single source of truth for web). Cross-platform canonical reference: [`../DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md). The `/settings/design-system` viewer is gated to `VITE_TODUS_ALLOWLISTED_EMAILS`.

## Web parity and responsive behavior (2026-09-06)

The mail shell provides phone navigation for Home, Tasks, Calendar, Meetings, Docs,
Search, and Chat. Content stays within the viewport beside the desktop sidebar.
Docs uses a page drawer on phones and resizable panels on desktop. Saves serialize
full document snapshots, expose save status and Retry, and delay route changes until
the save succeeds. Browser close prompts while edits are pending; forced termination
is not a durable offline save mechanism.

Tasks support due times and `?taskId=` detail links with loading and retry states.
Calendar reads secondary calendars per account, retains the event account for writes,
and fetches the selected grid range. The Dates drawer leaves room for the grid on
phones. Meetings separates query failure from empty results and places future dates
under Upcoming. Home includes overdue tasks before today's work.

See the [comparison and screenshot evidence](audits/web-parity-2026-09-06.md) for
verified behavior and remaining backend/native limits.

## Web mail safety (2026-09-06)

Thread identities include their account in the web UI. Backend scope validation
resolves owned accounts and strips the UI wrapper before calling the provider.
Root cache persistence and Undo records are bound to the signed-in user. Compose
uses one guarded Sheet. Draft changes save in order and failed sends retain text.

Outbox lists pending, sending, sent, cancelled and uncertain delivery records from
one fixed account Durable Object. The provider call runs once after a saved state
reservation. Uncertain delivery requires checking Sent instead of an automatic
resend. Label rules add approved custom labels without removing Inbox or manual
labels. Email HTML uses a scriptless frame with explicit remote-image permission.

Calendar edits preserve account and occurrence identity, merge guest changes with
provider conflict checks, support self RSVP, and retain forms on write failure.
See the [replacement assessment](audits/notion-mail-replacement-2026-09-06.md) for
feature limits and the required real provider acceptance run.


## Reply and draft sessions (2026-09-07)

A reply has its own `replyDraftId`; the standalone compose `draftId` cannot select it.
The mail layout owns one reply dock so reader and viewport changes cannot unmount
unsaved text. A shared navigation guard saves before list, keyboard, account and route
changes. The dock pins account, thread and reply mode for its editing session.

Each draft editor performs a fresh account-scoped provider read. The mounted editor
keeps that snapshot while the user types. File decoding must succeed for every saved
attachment before editing starts. Read or decoding failures show Retry.


Live mail sockets belong to `MailRealtimeProvider`, mounted in the mail layout.
Each enabled owned account and the default account share one socket with chat.
Updates refresh the matching account reader and both single and unified inbox
queries while the AI panel is closed. Reconnect invalidates missed data. Account
switches reset live query observers so every consumer receives the new default.
