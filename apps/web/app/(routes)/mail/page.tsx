/**
 * `/mail` — landing resolver.
 *
 * Every authenticated entry point (login, signup, the marketing index) sends
 * users here rather than hard-coding `/mail/inbox`, so the synced
 * `openOnLaunch` / `resumeLastViewedPage` settings get a chance to apply.
 * Falls back to the inbox whenever settings aren't available.
 */
import { DEFAULT_LAUNCH_ROUTE, resolveLaunchRoute } from '@/lib/launch-route';
import { useSettings } from '@/hooks/use-settings';
import { Navigate } from 'react-router';

export default function MailIndexPage() {
  const { data, isLoading, isError } = useSettings();

  // Don't guess while settings are still in flight — a wrong first navigation
  // would be visible as a flash and would clobber the resumed route.
  if (isLoading) return null;

  const target = isError ? DEFAULT_LAUNCH_ROUTE : resolveLaunchRoute(data?.settings);
  return <Navigate to={target} replace />;
}
