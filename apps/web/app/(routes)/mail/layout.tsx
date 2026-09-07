import { SubscriptionSuccessWatcher } from '@/components/subscription-success-watcher';
import { ConnectionWrapper } from '@/components/connection/connection-wrapper';
import { MailRealtimeProvider } from '@/providers/mail-realtime-provider';
import { useActiveConnection } from '@/hooks/use-connections';
import { OnboardingWrapper } from '@/components/onboarding';
import AIToggleButton from '@/components/ai-toggle-button';
import { ReplyDock } from '@/components/mail/reply-dock';
import { AppSidebar } from '@/components/ui/app-sidebar';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { writeLastMailRoute } from '@/lib/launch-route';
import { navigationConfig } from '@/config/navigation';
import { useAISidebar } from '@/hooks/use-ai-sidebar';
import { Outlet, useLocation } from 'react-router';
import { lazy, Suspense, useEffect } from 'react';

const AISidebar = lazy(() => import('@/components/ui/ai-sidebar'));

// Chat subscribes to the shared account socket only while its panel is open.
function AISidebarGate() {
  const { data: activeConnection } = useActiveConnection();
  const { open } = useAISidebar();
  if (!activeConnection?.id || !open) return null;
  return <AISidebar />;
}

// HotkeyProviderWrapper lives in the parent (routes) layout. Mounting it here
// too would register every shortcut twice (every keypress fires twice — see
// bug #3). The mail-specific hotkey scopes are still active because the
// parent provider renders MailListHotkeys + ThreadDisplayHotkeys.
export default function MailLayout() {
  const location = useLocation();
  // Keep one chat consumer for the shared socket.
  const isOnChatPage = location.pathname.startsWith('/mail/chat');

  // Remember where the user was so `/mail` can resume it when the
  // `resumeLastViewedPage` setting is on. Search params are kept so an open
  // thread (`?threadId=`) comes back with the list.
  useEffect(() => {
    writeLastMailRoute(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);

  const mobileSection = navigationConfig.mail.sections
    .flatMap((section) => section.items)
    .find(
      (item) =>
        item.id !== 'email' &&
        (location.pathname === item.url || location.pathname.startsWith(`${item.url}/`)),
    );

  return (
    <MailRealtimeProvider>
      <AppSidebar />
      <div className="bg-sidebar flex h-dvh min-h-0 min-w-0 flex-1 flex-col">
        {mobileSection && (
          <div className="bg-background flex shrink-0 items-center gap-2 border-b px-3 py-2 md:hidden">
            <SidebarTrigger className="size-10" />
            <span className="text-sm font-medium">{mobileSection.title}</span>
          </div>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden [&>div]:max-h-full">
          <Outlet />
        </div>
      </div>
      <ReplyDock />
      <OnboardingWrapper />
      <ConnectionWrapper />
      {/* AI chat persists across all mail pages — gated above on activeConnection */}
      {!isOnChatPage && (
        <Suspense fallback={null}>
          <AISidebarGate />
        </Suspense>
      )}
      {!isOnChatPage && <AIToggleButton />}
      {/* Detects `?success=true` after Stripe Checkout and refreshes plan cache */}
      <SubscriptionSuccessWatcher />
    </MailRealtimeProvider>
  );
}
