import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import {
  Bell,
  Lightning,
  Mail,
  PencilCompose,
  ScanEye,
  Tag,
  User,
  X,
  Search,
} from '../icons/icons';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ResizablePanel, ResizablePanelGroup, ResizableHandle } from '@/components/ui/resizable';
import { useCategorySettings, useDefaultCategoryId } from '@/hooks/use-categories';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { useConnectionFilter } from '@/providers/connection-filter-provider';
import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { AccountQueryProvider, useTRPC } from '@/providers/query-provider';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutoLabelDialog } from '@/components/labels/auto-label-dialog';
import { useCommandPalette } from '../context/command-palette-context';
import SelectAllCheckbox from '@/components/mail/select-all-checkbox';
import { useOptimisticActions } from '@/hooks/use-optimistic-actions';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { useHotkeys, useHotkeysContext } from 'react-hotkeys-hook';
import { ThreadDisplay } from '@/components/mail/thread-display';
import { useSavedMailViews } from '@/hooks/use-saved-mail-views';
import { Check, ChevronDown, RefreshCcw } from 'lucide-react';
import { useMediaQuery } from '../../hooks/use-media-query';
import { Link, useNavigate, useParams } from 'react-router';
import useSearchLabels from '@/hooks/use-labels-search';
import * as CustomIcons from '@/components/icons/icons';
import { MailList } from '@/components/mail/mail-list';
import { BulkMailToolbar } from './bulk-mail-toolbar';
import { useMail } from '@/components/mail/use-mail';
import { SidebarToggle } from '../ui/sidebar-toggle';
import { PricingDialog } from '../ui/pricing-dialog';
import { clearBulkSelectionAtom } from './use-mail';
import { useSettings } from '@/hooks/use-settings';
import { useThreads } from '@/hooks/use-threads';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { OutboxDialog } from './outbox-dialog';
import { qualifyThreadId } from '@zero/shared';
import { Badge } from '@/components/ui/badge';
import { m } from '@/paraglide/messages';
import { isMac } from '@/lib/platform';
import { cn } from '@/lib/utils';
import { useAtom } from 'jotai';
import { toast } from 'sonner';

const LOCAL_AUTO_SYNC_INTERVAL_MS = 60_000;
const isLocalAutoSyncEnabled =
  import.meta.env.DEV &&
  String(import.meta.env.VITE_PUBLIC_BACKEND_URL ?? '').includes('localhost');

function MailAssistantNudges({ folder }: { folder: string }) {
  const trpc = useTRPC();
  const { data: settings } = useSettings();
  const { data: accounts } = useConnections();
  const { enabledConnectionIds } = useConnectionFilter();
  const [, setThreadId] = useQueryState('threadId');
  const [openQueue, setOpenQueue] = useState<string | null>(null);
  const queues = [
    { id: 'needs_you', title: 'Needs reply' },
    { id: 'waiting_on', title: 'Waiting on others' },
    { id: 'scheduling', title: 'Scheduling' },
    { id: 'drafts_ready', title: 'Drafts ready' },
    { id: 'likely_dropped', title: 'Likely dropped' },
  ] as const;
  const enabled =
    folder === 'inbox' &&
    accounts !== undefined &&
    settings?.settings.assistantAutomationPolicy.assistantThreadActionsVisible !== false;
  const queueQueries = useQueries({
    queries: queues.map((queue) =>
      trpc.assistant.listOpenLoops.queryOptions(
        {
          queue: queue.id,
          status: 'open',
          connectionIds: [...enabledConnectionIds].sort(),
          limit: 20,
        },
        { enabled, staleTime: 60 * 1000 },
      ),
    ),
  });

  if (!enabled || !queueQueries.some((query) => query.isError || query.data?.loops.length))
    return null;

  return (
    <div className="px-4 pb-3">
      <div className="border-border/60 bg-background/95 rounded-[18px] border p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] backdrop-blur-sm dark:bg-[#121212]">
        <div className="mb-2.5 flex items-start justify-between gap-3">
          <div>
            <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-[0.12em]">
              Assistant
            </p>
            <p className="text-muted-foreground mt-1 text-[12px] leading-5">
              Suggestions from reviewed mail in your visible accounts. Open a queue to review each
              thread.
            </p>
          </div>
          {queueQueries.some((query) => query.isFetching) && (
            <RefreshCcw className="text-muted-foreground h-3.5 w-3.5 shrink-0 animate-spin" />
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {queues.map((queue, index) => {
            const query = queueQueries[index];
            const loops = query.data?.loops ?? [];
            if (!loops.length && !query.isError) return null;
            return (
              <Popover
                key={queue.id}
                open={openQueue === queue.id}
                onOpenChange={(open) => setOpenQueue(open ? queue.id : null)}
              >
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2">
                    {queue.title}
                    <Badge variant="secondary">
                      {query.isError ? '!' : loops.length === 20 ? '20+' : loops.length}
                    </Badge>
                    <ChevronDown className="h-3.5 w-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">{queue.title}</p>
                    <Button variant="ghost" size="sm" onClick={() => setOpenQueue(null)}>
                      Close
                    </Button>
                  </div>
                  {query.isError ? (
                    <div className="space-y-2 text-sm">
                      <p>Could not load this queue.</p>
                      <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                        Retry
                      </Button>
                    </div>
                  ) : (
                    <>
                      <p className="text-muted-foreground mb-2 text-xs">
                        Up to 20 recent suggestions. This is not a full inbox count.
                      </p>
                      <div className="max-h-[min(60vh,28rem)] space-y-1 overflow-y-auto">
                        {loops.map((loop) => {
                          const account = accounts?.connections.find(
                            (item) => item.id === loop.connectionId,
                          );
                          const scopedThreadId =
                            loop.threadId && account && !loop.legacyAccountScope
                              ? qualifyThreadId(account.id, loop.threadId)
                              : null;
                          const content = (
                            <>
                              <span className="block text-sm font-medium">
                                {loop.actionLine || loop.title}
                              </span>
                              <span className="text-muted-foreground mt-0.5 block text-xs">
                                {loop.summary}
                              </span>
                              <span className="text-muted-foreground mt-1 block text-xs">
                                {loop.legacyAccountScope
                                  ? 'Older suggestion shown with the current default account. Open the original account and create this suggestion again.'
                                  : (account?.email ?? 'No linked email account')}
                              </span>
                            </>
                          );
                          return scopedThreadId ? (
                            <button
                              key={loop.id}
                              type="button"
                              className="hover:bg-muted focus-visible:ring-ring w-full rounded-md border border-transparent p-2 text-left focus-visible:outline-none focus-visible:ring-2"
                              onClick={() => {
                                void setThreadId(scopedThreadId);
                                setOpenQueue(null);
                              }}
                            >
                              {content}
                            </button>
                          ) : (
                            <div key={loop.id} className="border-border/50 rounded-md border p-2">
                              {content}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </PopoverContent>
              </Popover>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function MailLayout() {
  const params = useParams<{ folder: string }>();
  const folder = params?.folder ?? 'inbox';
  const [mail, setMail] = useMail();
  const [, clearBulkSelection] = useAtom(clearBulkSelectionAtom);
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const { data: session, isPending } = useSession();
  const prevFolderRef = useRef(folder);
  const { enableScope, disableScope } = useHotkeysContext();
  const { data: activeConnection } = useActiveConnection();
  const { activeFilters, clearAllFilters, openSavedViews } = useCommandPalette();
  const savedView = useSavedMailViews();
  const autoLabelConnection = savedView.requested
    ? savedView.active
      ? savedView.connections.data?.connections.find(
          (item) => item.id === savedView.active?.connectionId,
        )
      : undefined
    : activeConnection;
  const [, setIsCommandPaletteOpen] = useQueryState('isCommandPaletteOpen');
  const localAutoSyncInFlightRef = useRef(false);
  const trpc = useTRPC();

  useEffect(() => {
    if (prevFolderRef.current !== folder && mail.bulkSelected.length > 0) {
      clearBulkSelection();
    }
    prevFolderRef.current = folder;
  }, [folder, mail.bulkSelected.length, clearBulkSelection]);

  useEffect(() => {
    if (!session?.user && !isPending) {
      navigate('/login');
    }
  }, [session?.user, isPending, navigate]);

  const [threadQuery, threadItems] = useThreads();
  const { isFetching, refetch: refetchThreads } = threadQuery;
  const mailboxFailures = useMemo(
    () => [
      ...new Set(
        threadQuery.data?.pages.flatMap((page) => {
          if (!('errors' in page) || !Array.isArray(page.errors)) return [];
          return page.errors.map((failure) => `${failure.connectionEmail}: ${failure.error}`);
        }) ?? [],
      ),
    ],
    [threadQuery.data],
  );
  const { mutateAsync: forceSync } = useMutation(trpc.mail.forceSync.mutationOptions());
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const { optimisticMarkAsRead } = useOptimisticActions();

  // Mark every visible unread thread as read. Mirrors macOS ⌘⇧M behavior.
  // Folder is captured at call time, so this naturally respects whichever
  // folder the user is viewing.
  const handleMarkAllRead = useCallback(() => {
    const unreadIds = (threadItems ?? [])
      .filter((t: { id: string; hasUnread?: boolean }) => t.hasUnread !== false)
      .map((t: { id: string }) => t.id);
    if (unreadIds.length === 0) {
      toast('No unread messages here');
      return;
    }
    optimisticMarkAsRead(unreadIds);
  }, [threadItems, optimisticMarkAsRead]);

  useHotkeys(
    'meta+shift+m, ctrl+shift+m',
    (event) => {
      event.preventDefault();
      handleMarkAllRead();
    },
    { enableOnFormTags: false },
  );

  const [threadId] = useQueryState('threadId');

  useEffect(() => {
    if (threadId) {
      console.log('Enabling thread-display scope, disabling mail-list');
      enableScope('thread-display');
      disableScope('mail-list');
    } else {
      console.log('Enabling mail-list scope, disabling thread-display');
      enableScope('mail-list');
      disableScope('thread-display');
    }

    return () => {
      console.log('Cleaning up mail/thread scopes');
      disableScope('thread-display');
      disableScope('mail-list');
    };
  }, [threadId, enableScope, disableScope]);

  //   const handleMailListMouseEnter = useCallback(() => {
  //     enableScope('mail-list');
  //   }, [enableScope]);

  //   const handleMailListMouseLeave = useCallback(() => {
  //     disableScope('mail-list');
  //   }, [disableScope]);

  // Add mailto protocol handler registration
  useEffect(() => {
    // Register as a mailto protocol handler if browser supports it
    if (typeof window !== 'undefined' && 'registerProtocolHandler' in navigator) {
      try {
        // Register the mailto protocol handler
        // When a user clicks a mailto: link, it will be passed to our dedicated handler
        // which will:
        // 1. Parse the mailto URL to extract email, subject and body
        // 2. Create a draft with these values
        // 3. Redirect to the compose page with just the draft ID
        // This ensures we don't keep the email content in the URL
        navigator.registerProtocolHandler('mailto', `/api/mailto-handler?mailto=%s`);
      } catch (error) {
        console.error('Failed to register protocol handler:', error);
      }
    }
  }, []);

  const defaultCategoryId = useDefaultCategoryId();
  const [category] = useQueryState('category', { defaultValue: defaultCategoryId });

  const handleClearFilters = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      clearAllFilters();
    },
    [clearAllFilters],
  );

  const handleExitBulkSelection = useCallback(() => {
    setMail({ ...mail, bulkSelected: [] });
  }, [mail, setMail]);

  const runLocalAutoSync = useCallback(
    async (skipWhenHidden: boolean = true) => {
      if (!isLocalAutoSyncEnabled) return;
      if (!session?.user?.id || !activeConnection?.id) return;
      if (
        skipWhenHidden &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      if (localAutoSyncInFlightRef.current) return;

      localAutoSyncInFlightRef.current = true;

      try {
        await forceSync();
        await refetchThreads();
      } catch (error) {
        console.error('Local auto-sync failed:', error);
      } finally {
        localAutoSyncInFlightRef.current = false;
      }
    },
    [activeConnection?.id, forceSync, refetchThreads, session?.user?.id],
  );

  const handleRefetchThreads = useCallback(() => {
    if (isLocalAutoSyncEnabled) {
      void runLocalAutoSync(false);
      return;
    }

    refetchThreads();
  }, [refetchThreads, runLocalAutoSync]);

  useEffect(() => {
    if (!isLocalAutoSyncEnabled) return;

    void runLocalAutoSync(false);

    const intervalId = window.setInterval(() => {
      void runLocalAutoSync();
    }, LOCAL_AUTO_SYNC_INTERVAL_MS);

    const handleWindowFocus = () => {
      void runLocalAutoSync();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runLocalAutoSync();
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [runLocalAutoSync]);

  const handleOpenCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen('true');
  }, [setIsCommandPaletteOpen]);

  return (
    <TooltipProvider delayDuration={0}>
      <PricingDialog />
      <div className="rounded-inherit z-5 relative flex p-0 md:mr-0.5 md:mt-1">
        <ResizablePanelGroup
          direction="horizontal"
          autoSaveId="mail-panel-layout"
          className="rounded-inherit overflow-hidden"
        >
          <ResizablePanel
            id="mail-list"
            order={1}
            defaultSize={35}
            minSize={35}
            maxSize={35}
            className={cn(
              `bg-panelLight dark:bg-panelDark mb-1 w-fit shadow-sm md:mr-[3px] md:rounded-2xl lg:flex lg:h-[calc(100dvh-8px)] lg:shadow-sm`,
              isDesktop && threadId && 'hidden lg:block',
            )}
            // onMouseEnter={handleMailListMouseEnter}
            // onMouseLeave={handleMailListMouseLeave}
          >
            <div className="flex h-dvh min-h-0 w-full flex-col overflow-hidden md:h-[calc(100dvh-10px)]">
              {mailboxFailures.length > 0 && (
                <div role="alert" className="shrink-0 space-y-1 border-b p-3 text-sm">
                  <p>Some mail could not load. The list is incomplete.</p>
                  {mailboxFailures.map((failure) => (
                    <p key={failure} className="text-muted-foreground break-words text-xs">
                      {failure}
                    </p>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isFetching}
                    onClick={() => void refetchThreads()}
                  >
                    Retry mailboxes
                  </Button>
                </div>
              )}
              <div className="z-15 shrink-0 p-4 pb-0">
                {savedView.requested && (
                  <div
                    role="status"
                    className="bg-muted/30 mb-2 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
                  >
                    <div className="min-w-0 basis-full">
                      <p className="font-medium">
                        {savedView.active?.name ??
                          (savedView.loading ? 'Loading saved view…' : 'Saved view unavailable')}
                      </p>
                      <p className="text-muted-foreground break-words text-xs">
                        {savedView.active
                          ? `${savedView.connections.data?.connections.find((item) => item.id === savedView.active?.connectionId)?.email ?? ''} · ${savedView.active.folder} · ${savedView.active.query || 'All messages'}${savedView.active.labelIds.length ? ` · ${savedView.active.labelIds.length} label filters` : ''}`
                          : savedView.error}
                      </p>
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => openSavedViews(true)}>
                      {savedView.active ? 'Edit view' : 'Manage views'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={clearAllFilters}>
                      Clear view
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <SidebarToggle className="order-1 h-10 w-10 shrink-0" />
                  <div className="order-3 flex h-10 shrink-0 items-center px-2">
                    <SelectAllCheckbox />
                  </div>

                  {autoLabelConnection?.providerId === 'google' && (
                    <div className="order-3 flex min-w-0 max-w-full flex-wrap items-center gap-2">
                      <AccountQueryProvider
                        key={autoLabelConnection.id}
                        connectionId={autoLabelConnection.id}
                      >
                        <AutoLabelDialog
                          accountEmail={autoLabelConnection.email}
                          accountId={autoLabelConnection.id}
                          selectedThreads={mail.bulkSelected}
                        />
                      </AccountQueryProvider>
                      <span
                        className="text-muted-foreground max-w-44 truncate text-xs"
                        title={`${savedView.requested ? 'Account' : 'Default account'}: ${autoLabelConnection.email}`}
                      >
                        {savedView.requested ? 'Account' : 'Default account'}:{' '}
                        {autoLabelConnection.email}
                      </span>
                    </div>
                  )}
                  {mail.bulkSelected.length === 0 ? (
                    <>
                      <div className="relative order-2 min-w-0 grow basis-[calc(100%_-_6rem)]">
                        <Button
                          variant="outline"
                          className={cn(
                            'text-muted-foreground border-border/40 bg-background/50 hover:bg-accent/30 focus-visible:ring-ring dark:border-border/20 dark:bg-background/40 relative flex h-10 w-full min-w-0 select-none items-center justify-start overflow-hidden rounded-2xl border pl-3 text-left text-sm font-normal shadow-none ring-0 backdrop-blur-sm transition-all focus-visible:ring-2 focus-visible:ring-offset-2',
                          )}
                          onClick={handleOpenCommandPalette}
                          aria-label="Search or filter mail"
                        >
                          <Search className="fill-muted-foreground h-4 w-4" />

                          <span className="ml-3 hidden truncate pr-20 lg:inline-block">
                            {savedView.active
                              ? savedView.active.query || savedView.active.name
                              : activeFilters.length > 0
                                ? activeFilters.map((f) => f.display).join(', ')
                                : 'Search or filter mail'}
                          </span>
                          <span className="ml-3 inline-block truncate pr-20 lg:hidden">
                            {savedView.active
                              ? savedView.active.name
                              : activeFilters.length > 0
                                ? `${activeFilters.length} filter${activeFilters.length > 1 ? 's' : ''}`
                                : 'Search mail'}
                          </span>
                        </Button>

                        <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-2">
                          {activeFilters.length > 0 && (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="pointer-events-auto h-6 rounded-full px-2 text-xs"
                              onClick={handleClearFilters}
                            >
                              Clear filters
                            </Button>
                          )}
                          <kbd className="bg-muted border-border/40 dark:bg-muted/40 pointer-events-none hidden h-6 select-none items-center gap-1 rounded border px-2 text-xs font-medium opacity-80 sm:flex">
                            <span className={cn('text-xs', isMac ? 'text-sm' : 'text-xs')}>
                              {isMac ? '⌘' : 'Ctrl'}
                            </span>
                            <span className="text-xs">K</span>
                          </kbd>
                        </div>
                      </div>

                      <div className="order-4 flex w-full min-w-0 items-center gap-1 overflow-x-auto pb-1">
                        <OutboxDialog />
                        {folder === 'draft' && (
                          <span className="text-muted-foreground text-xs">
                            Drafts: {activeConnection?.email}
                          </span>
                        )}
                        {activeConnection?.providerId === 'google' &&
                          folder === 'inbox' &&
                          !savedView.requested && (
                            <>
                              <CategoryDropdown isMultiSelectMode={mail.bulkSelected.length > 0} />
                            </>
                          )}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-10 w-10 shrink-0 rounded-2xl"
                              onClick={handleMarkAllRead}
                              aria-label="Mark all as read"
                            >
                              <Check className="h-4 w-4" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            <span className="text-xs">
                              Mark all as read
                              <kbd className="bg-muted ml-2 rounded border px-1 py-0.5 text-[10px]">
                                {isMac ? '⌘⇧M' : 'Ctrl ⇧ M'}
                              </kbd>
                            </span>
                          </TooltipContent>
                        </Tooltip>
                        <Button variant="outline" className="h-10" onClick={() => openSavedViews()}>
                          Saved views
                        </Button>
                        <DailyBriefBell />
                      </div>
                    </>
                  ) : (
                    <div className="order-2 w-full min-w-0 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-foreground text-sm font-medium">
                          {mail.bulkSelected.length} selected
                        </div>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={handleExitBulkSelection}
                              className="h-8 gap-2 rounded-full"
                            >
                              <X className="h-3 w-3" />
                              <span className="text-xs">ESC</span>
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>
                            {m['common.actions.exitSelectionModeEsc']()}
                          </TooltipContent>
                        </Tooltip>
                      </div>
                      <BulkMailToolbar
                        selectedIds={mail.bulkSelected}
                        folder={folder}
                        scopeKey={savedView.scopeKey}
                      />
                    </div>
                  )}

                  <Button
                    onClick={handleRefetchThreads}
                    variant="ghost"
                    size="icon"
                    aria-label="Refresh inbox"
                    className="hover:bg-accent/50 order-3 h-10 w-10 shrink-0 rounded-full border-none bg-transparent backdrop-blur-sm"
                  >
                    <RefreshCcw className="text-muted-foreground h-4 w-4" />
                  </Button>
                </div>
              </div>

              <div className="shrink-0 px-4 pt-2">
                <div
                  className={cn(
                    `${category === 'Important' ? 'bg-[#F59E0D]' : category === 'All Mail' ? 'bg-[#006FFE]' : category === 'Personal' ? 'bg-[#39ae4a]' : category === 'Updates' ? 'bg-[#8B5CF6]' : category === 'Promotions' ? 'bg-[#F43F5E]' : category === 'Unread' ? 'bg-[#FF4800]' : 'bg-[#F59E0D]'}`,
                    'h-0.5 w-full rounded-full transition-opacity',
                    isFetching ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </div>

              <div className="z-1 relative flex min-h-0 flex-1 flex-col overflow-hidden pt-0">
                <MailAssistantNudges folder={folder} />
                <div className="min-h-0 flex-1">
                  <MailList />
                </div>
              </div>
            </div>
          </ResizablePanel>

          <ResizableHandle className="mr-0.5 hidden opacity-0 md:block" />

          {isDesktop && (
            <ResizablePanel
              id="thread-display"
              order={2}
              className={cn(
                'bg-panelLight dark:bg-panelDark mb-1 mr-0.5 w-fit rounded-2xl shadow-sm lg:h-[calc(100dvh-8px)]',
                // Only show on md screens and larger when there is a threadId
                !threadId && 'hidden lg:block',
              )}
              defaultSize={30}
              minSize={30}
            >
              <div className="relative flex-1">
                <ThreadDisplay />
              </div>
            </ResizablePanel>
          )}

          {/* Mobile Thread View */}
          {isMobile && threadId && (
            <div className="bg-panelLight dark:bg-panelDark fixed inset-0 z-50">
              <div className="flex h-full flex-col">
                <div className="h-full overflow-y-auto outline-none">
                  <ThreadDisplay />
                </div>
              </div>
            </div>
          )}
        </ResizablePanelGroup>
      </div>
      {isMobile && <ComposeFloatingButton />}
    </TooltipProvider>
  );
}

// Start a separate compose session from the mobile action.
function ComposeFloatingButton() {
  const { isReplyOpen } = useReplyNavigation();
  const [composeState, setComposeState] = useQueryStates({
    isComposeOpen: parseAsString,
    draftId: parseAsString,
    composeSession: parseAsString,
    threadId: parseAsString,
    activeReplyId: parseAsString,
    replyDraftId: parseAsString,
    mode: parseAsString,
    to: parseAsString,
    subject: parseAsString,
    body: parseAsString,
    cc: parseAsString,
    bcc: parseAsString,
  });

  const handleCompose = () => {
    void setComposeState({
      isComposeOpen: 'true',
      draftId: null,
      composeSession: crypto.randomUUID(),
      threadId: null,
      activeReplyId: null,
      replyDraftId: null,
      mode: null,
      to: null,
      subject: null,
      body: null,
      cc: null,
      bcc: null,
    });
  };

  if (
    composeState.isComposeOpen ||
    isReplyOpen ||
    (composeState.mode && composeState.activeReplyId)
  )
    return null;

  return (
    <button
      onClick={handleCompose}
      aria-label="Compose email"
      className="bg-mainBlue hover:bg-mainBlue/90 fixed bottom-20 right-4 z-50 flex h-14 w-14 items-center justify-center rounded-full shadow-lg transition-colors md:hidden"
    >
      <PencilCompose className="h-5 w-5 fill-white" aria-hidden="true" />
    </button>
  );
}

interface CategoryItem {
  id: string;
  name: string;
  searchValue: string;
  icon?: React.ReactNode;
  colors?: string;
}

export const Categories = () => {
  const defaultCategoryIdInner = useDefaultCategoryId();
  const categorySettings = useCategorySettings();
  const [activeCategory] = useQueryState('category', {
    defaultValue: defaultCategoryIdInner,
  });

  const categories = categorySettings.map((cat) => {
    const base = {
      id: cat.id,
      name: (() => {
        const key = `common.mailCategories.${cat.id
          .split(' ')
          .map((w, i) => (i === 0 ? w.toLowerCase() : w))
          .join('')}` as keyof typeof m;
        return m[key] && typeof m[key] === 'function' ? (m[key] as () => string)() : cat.name;
      })(),
      searchValue: cat.searchValue,
    } as const;

    // Helper to decide fill colour depending on selection
    const isSelected = activeCategory === cat.id;
    if (cat.icon && cat.icon in CustomIcons) {
      const DynamicIcon = CustomIcons[cat.icon as keyof typeof CustomIcons];
      return {
        ...base,
        icon: (
          <DynamicIcon
            className={cn(
              'fill-muted-foreground h-4 w-4 dark:fill-white',
              isSelected && 'fill-white',
            )}
          />
        ),
      };
    }

    switch (cat.id) {
      case 'Important':
        return {
          ...base,
          icon: (
            <Lightning
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'All Mail':
        return {
          ...base,
          icon: (
            <Mail
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
          colors: 'border-0 bg-mainBlue text-white hover:bg-mainBlue/90',
        };
      case 'Personal':
        return {
          ...base,
          icon: (
            <User
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Promotions':
        return {
          ...base,
          icon: (
            <Tag
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Updates':
        return {
          ...base,
          icon: (
            <Bell
              className={cn('fill-muted-foreground dark:fill-white', isSelected && 'fill-white')}
            />
          ),
        };
      case 'Unread':
        return {
          ...base,
          icon: (
            <ScanEye
              className={cn(
                'fill-muted-foreground h-4 w-4 dark:fill-white',
                isSelected && 'fill-white',
              )}
            />
          ),
        };
      default:
        return base;
    }
  });

  return categories as CategoryItem[];
};
interface CategoryDropdownProps {
  isMultiSelectMode?: boolean;
}

function CategoryDropdown({ isMultiSelectMode }: CategoryDropdownProps) {
  const categorySettings = useCategorySettings();
  const { setLabels, labels } = useSearchLabels();
  const params = useParams<{ folder: string }>();
  const folder = params?.folder ?? 'inbox';
  const [isOpen, setIsOpen] = useState(false);

  const handleLabelChange = useCallback(
    (searchValue: string) => {
      const trimmed = searchValue.trim();
      if (!trimmed) {
        setLabels([]);
        return;
      }

      const parsedLabels = trimmed
        .split(',')
        .map((label) => label.trim())
        .filter((label) => label.length > 0);

      if (parsedLabels.length === 0) {
        setLabels([]);
        return;
      }

      const currentLabelsSet = new Set(labels);
      const parsedLabelsSet = new Set(parsedLabels);

      const allLabelsSelected = parsedLabels.every((label) => currentLabelsSet.has(label));

      if (allLabelsSelected) {
        const updatedLabels = labels.filter((label) => !parsedLabelsSet.has(label));
        setLabels(updatedLabels);
      } else {
        const newLabelsSet = new Set([...labels, ...parsedLabels]);
        setLabels(Array.from(newLabelsSet));
      }
    },
    [labels, setLabels],
  );

  useHotkeys(
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    (key) => {
      const category = categorySettings[key.key === '0' ? 9 : Number(key.key) - 1];
      if (!category) return;
      handleLabelChange(category.searchValue);
    },
    {
      enabled: folder === 'inbox' && !isMultiSelectMode,
      scopes: ['mail-list'],
      preventDefault: true,
      enableOnFormTags: false,
    },
    [categorySettings, handleLabelChange],
  );

  if (folder !== 'inbox' || isMultiSelectMode) return null;

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className={cn(
            'text-muted-foreground border-border/40 bg-background/50 hover:bg-accent/30 dark:border-border/20 dark:bg-background/40 flex h-10 min-w-fit items-center gap-2 rounded-lg border px-3 backdrop-blur-sm transition-all',
          )}
          aria-label="Filter inbox"
          aria-expanded={isOpen}
          aria-haspopup="menu"
        >
          <span className="text-sm font-medium">
            {labels.length > 0
              ? `${labels.length} filter${labels.length > 1 ? 's' : ''}`
              : 'Filter inbox'}
          </span>
          <ChevronDown
            className={cn(
              'text-muted-foreground h-4 w-4 transition-transform duration-200',
              isOpen ? 'rotate-180' : 'rotate-0',
            )}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="border-border/50 bg-popover w-48 rounded-xl border p-2"
        align="start"
        role="menu"
        aria-label="Label filter options"
      >
        {categorySettings.map((category) => (
          <DropdownMenuItem
            key={category.id}
            className="hover:bg-accent/50 flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleLabelChange(category.searchValue);
            }}
            role="menuitemcheckbox"
            aria-checked={
              category.searchValue === ''
                ? labels.length === 0
                : category.searchValue.split(',').some((value) => labels.includes(value))
            }
          >
            <span className="text-foreground font-medium capitalize">
              {category.name.toLowerCase()}
            </span>
            {/* Special case: empty searchValue means "All Mail" - shows everything */}
            {(category.searchValue === ''
              ? labels.length === 0
              : category.searchValue.split(',').some((val) => labels.includes(val))) && (
              <Check className="text-primary ml-auto h-4 w-4" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ─── DailyBriefBell ─────────────────────────────────────────────────────────
// Compact AI digest popover. Mirrors macOS `MacNotificationCenterView` so
// users can glance at the most urgent reply, next event, and top task from
// any mail page without bouncing through /mail/home.
const BRIEF_SEEN_KEY = 'mail.dailyBrief.lastSeen';

function DailyBriefBell() {
  const trpc = useTRPC();
  const {
    data: briefing,
    isLoading,
    dataUpdatedAt,
  } = useQuery(trpc.assistant.getBriefing.queryOptions(undefined, { staleTime: 60_000 }));

  const urgentReply = briefing?.today?.urgentReply;
  const urgentReplyHref =
    urgentReply?.threadId && urgentReply.connectionId
      ? `/mail/inbox?threadId=${encodeURIComponent(qualifyThreadId(urgentReply.connectionId, urgentReply.threadId))}`
      : null;
  const urgentReplyCard = urgentReply ? (
    <div className="bg-muted/15 rounded-md border px-3 py-2">
      <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
        Urgent reply
      </p>
      <p className="mt-0.5 line-clamp-2 text-[13px] font-medium">{urgentReply.title}</p>
    </div>
  ) : null;

  // Track when the user last viewed the brief so the "unread" dot can be
  // dismissed by simply opening the popover. Without this the dot was
  // permanent even after the user had clearly seen the content.
  const [lastSeenAt, setLastSeenAt] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const raw = window.localStorage.getItem(BRIEF_SEEN_KEY);
      return raw ? Number(raw) : 0;
    } catch {
      return 0;
    }
  });
  const itemCount =
    (briefing?.needsYou?.length ?? 0) +
    (briefing?.waitingOn?.length ?? 0) +
    (briefing?.prepared?.length ?? 0);
  // `dataUpdatedAt` is the timestamp TanStack stamps when this query's data last
  // changed, so it stays fixed until the brief actually refetches. Deriving it
  // from `Date.now()` instead made the comparison below true on every render —
  // the dot reappeared the instant the popover closed, which defeated the whole
  // seen-tracking mechanism.
  const briefingLoadedAt = briefing ? dataUpdatedAt : 0;
  const hasUnseen = itemCount > 0 && briefingLoadedAt > lastSeenAt;

  const markSeen = () => {
    const now = Date.now();
    setLastSeenAt(now);
    try {
      window.localStorage.setItem(BRIEF_SEEN_KEY, String(now));
    } catch {
      // ignore
    }
  };

  return (
    <Popover onOpenChange={(open) => open && markSeen()}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-10 w-10 shrink-0 rounded-2xl"
          aria-label="Daily brief"
        >
          <Bell className="h-4 w-4" />
          {hasUnseen && (
            <span className="bg-mainBlue absolute right-2 top-2 h-1.5 w-1.5 rounded-full" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[340px] p-3">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-muted-foreground text-[12px] font-semibold uppercase tracking-wider">
            Today's brief
          </p>
          <Link to="/mail/home" className="text-muted-foreground hover:text-foreground text-[11px]">
            View full
          </Link>
        </div>
        {isLoading ? (
          <div className="space-y-2">
            {['s1', 's2', 's3'].map((k) => (
              <div key={k} className="bg-muted/50 h-12 animate-pulse rounded-lg" />
            ))}
          </div>
        ) : !briefing ? (
          <p className="text-muted-foreground py-4 text-center text-[12px]">
            No brief available yet.
          </p>
        ) : (
          <div className="space-y-2">
            {urgentReplyHref ? (
              <Link to={urgentReplyHref} className="hover:bg-accent/60 block rounded-md">
                {urgentReplyCard}
              </Link>
            ) : (
              urgentReplyCard
            )}
            {briefing.today?.nextEvent ? (
              <Link
                to={`/mail/meetings/${briefing.today.nextEvent.id}`}
                className="bg-muted/15 hover:bg-accent/60 block rounded-md border px-3 py-2"
              >
                <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
                  Next event
                </p>
                <p className="mt-0.5 line-clamp-2 text-[13px] font-medium">
                  {briefing.today.nextEvent.title}
                </p>
              </Link>
            ) : null}
            {briefing.today?.topTask ? (
              <Link
                to="/mail/tasks"
                className="bg-muted/15 hover:bg-accent/60 block rounded-md border px-3 py-2"
              >
                <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
                  Top task
                </p>
                <p className="mt-0.5 line-clamp-2 text-[13px] font-medium">
                  {briefing.today.topTask.title}
                </p>
              </Link>
            ) : null}
            {!briefing.today?.urgentReply &&
              !briefing.today?.nextEvent &&
              !briefing.today?.topTask && (
                <p className="text-muted-foreground py-4 text-center text-[12px]">
                  You're all caught up.
                </p>
              )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
