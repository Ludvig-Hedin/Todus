/**
 * Launch-route resolution — makes the synced `openOnLaunch` /
 * `resumeLastViewedPage` settings actually do something on web.
 *
 * Both keys already existed in the shared user-settings schema (they back the
 * iOS/macOS `@AppStorage` equivalents) and the web settings UI already wrote
 * them, but nothing on web ever read them: every entry point hard-redirected to
 * `/mail/inbox`. `/mail` is now the single place that decides.
 */

/** Where the user was last seen inside the mail product, for "resume". */
const LAST_ROUTE_KEY = 'mail.lastViewedRoute';

/** Paths that must never be resumed into — transient or modal-ish surfaces. */
const NON_RESUMABLE = ['/mail/compose', '/mail/create', '/mail/under-construction'];

export type OpenOnLaunch = 'home' | 'inbox' | 'tasks' | 'calendar';

const LAUNCH_ROUTES: Record<OpenOnLaunch, string> = {
  home: '/mail/home',
  inbox: '/mail/inbox',
  tasks: '/mail/tasks',
  calendar: '/mail/calendar',
};

export const DEFAULT_LAUNCH_ROUTE = LAUNCH_ROUTES.inbox;

export function writeLastMailRoute(path: string) {
  if (typeof window === 'undefined') return;
  // `/mail` itself is the resolver — recording it would make resume a no-op loop.
  if (path === '/mail' || path === '/mail/') return;
  if (!path.startsWith('/mail/')) return;
  if (NON_RESUMABLE.some((p) => path.startsWith(p))) return;
  try {
    localStorage.setItem(LAST_ROUTE_KEY, path);
  } catch {
    // private mode — resume silently degrades to openOnLaunch
  }
}

export function readLastMailRoute(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LAST_ROUTE_KEY);
    if (!raw || !raw.startsWith('/mail/')) return null;
    if (NON_RESUMABLE.some((p) => raw.startsWith(p))) return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * Resume wins over `openOnLaunch` when enabled and a usable route is stored —
 * matching the macOS ordering, where the resumed page is what the user sees and
 * `openOnLaunch` is the fallback for a first run.
 */
export function resolveLaunchRoute(settings?: {
  openOnLaunch?: string | null;
  resumeLastViewedPage?: boolean | null;
}): string {
  if (settings?.resumeLastViewedPage) {
    const last = readLastMailRoute();
    if (last) return last;
  }
  const key = settings?.openOnLaunch as OpenOnLaunch | undefined;
  return (key && LAUNCH_ROUTES[key]) || DEFAULT_LAUNCH_ROUTE;
}
