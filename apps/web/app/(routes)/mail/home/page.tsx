/**
 * Home page — iOS/macOS parity redesign.
 * Section headers: icon + title + count badge + "+" action button.
 * Sections: Today's Events (Calendar CTA) → Due Tasks → Recent Emails.
 */
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Inbox,
  MoreHorizontal,
  Plus,
  CalendarDays,
  CheckSquare2,
  Mail,
  ExternalLink,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BackgroundRefreshIndicator } from '@/components/ui/background-refresh-indicator';
import { formatDistanceToNow, isToday, format, startOfDay, endOfDay } from 'date-fns';
import { getScopedTRPCClient, useTRPC } from '@/providers/query-provider';
import { TaskItemCompact } from '@/components/tasks/task-item';
import { useActiveConnection } from '@/hooks/use-connections';
import { authClient, useSession } from '@/lib/auth-client';
import { upsertTaskInTaskCaches } from '@/lib/task-cache';
import { useSettings } from '@/hooks/use-settings';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { useThread } from '@/hooks/use-threads';
import { qualifyThreadId } from '@zero/shared';
import { Badge } from '@/components/ui/badge';
import { Link, redirect } from 'react-router';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type CalendarEvent = Outputs['calendar']['events']['events'][number];
type AssistantBriefing = Outputs['assistant']['getBriefing'];

// Auth guard
export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return {};
}

// Greeting based on time of day
function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

// ─── SectionHeader ────────────────────────────────────────────────────────────
// iOS-style section header: icon + title + count badge + optional "+" action button

function SectionHeader({
  icon: Icon,
  title,
  count,
  linkTo,
  onAdd,
  isUpdating = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  count?: number;
  linkTo?: string;
  onAdd?: () => void;
  isUpdating?: boolean;
}) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <Icon className="text-muted-foreground h-4 w-4 shrink-0" />
      <span className="text-[15px] font-semibold leading-none">{title}</span>
      {typeof count === 'number' && count > 0 && (
        <span className="bg-muted text-muted-foreground rounded-full px-1.5 py-0.5 text-[11px] font-bold">
          {count}
        </span>
      )}
      <div className="ml-auto flex items-center gap-1">
        {isUpdating && <BackgroundRefreshIndicator className="mr-1" />}
        {linkTo && (
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="text-muted-foreground h-7 gap-1 px-2 text-[12px]"
          >
            <Link to={linkTo}>
              See all
              <ArrowRight className="h-3 w-3" />
            </Link>
          </Button>
        )}
        {onAdd && (
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onAdd}>
            <Plus className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

// ─── Section container with card styling ──────────────────────────────────────

function Section({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('bg-card rounded-xl border px-4 py-4', className)}>{children}</div>;
}

export default function HomePage() {
  const { data: session } = useSession();
  const { data: activeConnection } = useActiveConnection();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: settings } = useSettings();
  const firstName = session?.user?.name?.split(' ')[0] ?? '';
  const assistantPolicy = settings?.settings.assistantAutomationPolicy;
  const showHomeBriefing =
    assistantPolicy?.briefingEnabled !== false && assistantPolicy?.showHomeBriefing !== false;

  const briefingQuery = useQuery(
    trpc.assistant.getBriefing.queryOptions(undefined, {
      enabled: showHomeBriefing,
      staleTime: 60 * 1000,
    }),
  );

  // Tasks — fetch all, filter client-side for "today or pending"
  const {
    data: tasksData,
    isLoading: tasksLoading,
    isFetching: isFetchingTasks,
  } = useQuery(
    trpc.tasks.list.queryOptions(
      { limit: 500 },
      {
        staleTime: 1000 * 60 * 5,
        refetchOnMount: false,
      },
    ),
  );
  const isTasksRefreshing = !!tasksData && !tasksLoading && isFetchingTasks;

  const todayTasks = useMemo(() => {
    const tasks = tasksData?.tasks ?? [];
    const todayEnd = endOfDay(new Date()).getTime();
    return tasks
      .filter((task) => {
        if (task.status === 'done') return false;
        if (!task.dueDate) return task.status === 'todo' || task.status === 'doing';
        return new Date(task.dueDate).getTime() <= todayEnd;
      })
      .sort((a, b) => {
        const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY;
        const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY;
        if (aDue !== bDue) return aDue - bDue;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      })
      .slice(0, 5);
  }, [tasksData]);

  // Quick task toggle from home page
  const updateTask = useMutation({
    ...trpc.tasks.update.mutationOptions(),
    onSuccess: ({ task }) => {
      upsertTaskInTaskCaches(queryClient, task);
    },
    onError: (err) => {
      console.error('Failed to update task:', err);
      toast.error('Could not update task. Please try again.');
    },
  });

  // Today's calendar events
  const todayStart = startOfDay(new Date()).toISOString();
  const todayEnd = endOfDay(new Date()).toISOString();
  const {
    data: eventsData,
    isLoading: eventsLoading,
    isFetching: isFetchingEvents,
  } = useQuery(
    trpc.calendar.events.queryOptions(
      { timeMin: todayStart, timeMax: todayEnd },
      {
        staleTime: 1000 * 60 * 3,
        refetchOnMount: false,
      },
    ),
  );
  const todayEvents = eventsData?.events ?? [];
  const calendarScopeMissing = eventsData?.scopeMissing ?? false;
  const isEventsRefreshing = !!eventsData && !eventsLoading && isFetchingEvents;

  // Pin the mailbox before loading or caching these thread IDs.
  const recentThreadsInput = { folder: 'inbox', q: '', maxResults: 5 };
  const recentThreadsOptions = trpc.mail.listThreads.infiniteQueryOptions(recentThreadsInput, {
    initialCursor: '',
    getNextPageParam: (lastPage) => lastPage?.nextPageToken ?? null,
    staleTime: 60 * 1000 * 2,
    enabled: Boolean(activeConnection?.id),
  });
  const threadsQuery = useInfiniteQuery({
    ...recentThreadsOptions,
    queryKey: [...recentThreadsOptions.queryKey, { connectionId: activeConnection?.id }],
    queryFn: async ({ pageParam, signal }) => {
      const connectionId = activeConnection?.id;
      if (!connectionId) throw new Error('No email account is selected.');
      const page = await getScopedTRPCClient(connectionId).mail.listThreads.query(
        {
          ...recentThreadsInput,
          cursor: typeof pageParam === 'string' ? pageParam : '',
        },
        { signal },
      );
      return {
        ...page,
        threads: page.threads.map((thread) => ({
          ...thread,
          id: qualifyThreadId(connectionId, thread.id),
        })),
      };
    },
  });
  const recentThreadIds = useMemo(
    () => (threadsQuery.data?.pages[0]?.threads ?? []).slice(0, 3).map((t) => t.id),
    [threadsQuery.data],
  );
  const isThreadsRefreshing =
    !!threadsQuery.data && !threadsQuery.isLoading && threadsQuery.isFetching;

  return (
    <div className="bg-background flex h-screen flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-[1280px] px-8 py-8 xl:px-12">
        {/* Greeting — first name only, date subtitle */}
        <div className="mb-8">
          <h1 className="text-[26px] font-bold tracking-tight">
            {getGreeting()}
            {firstName ? `, ${firstName}` : ''}
          </h1>
          <p className="text-muted-foreground mt-0.5 text-[13px]">
            {format(new Date(), 'EEEE, MMMM d')}
          </p>
        </div>

        <div className="flex flex-col gap-4">
          {showHomeBriefing && (
            <Section className="space-y-4">
              <SectionHeader
                icon={Sparkles}
                title="Assistant Briefing"
                isUpdating={
                  !!briefingQuery.data && !briefingQuery.isLoading && briefingQuery.isFetching
                }
              />
              {briefingQuery.isLoading ? (
                <div className="flex flex-col gap-2">
                  {['briefing-skeleton-1', 'briefing-skeleton-2', 'briefing-skeleton-3'].map(
                    (key) => (
                      <div key={key} className="bg-muted/50 h-12 animate-pulse rounded-lg" />
                    ),
                  )}
                </div>
              ) : briefingQuery.isError ? (
                <div className="border-destructive/30 bg-destructive/5 text-destructive flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-[13px]">
                  <p>Couldn&apos;t load your briefing.</p>
                  <button
                    type="button"
                    onClick={() => void briefingQuery.refetch()}
                    className="border-destructive/40 hover:bg-destructive/10 rounded-md border px-2 py-1 text-[12px] font-medium transition-colors"
                  >
                    Retry
                  </button>
                </div>
              ) : briefingQuery.data ? (
                <AssistantBriefingBlock briefing={briefingQuery.data} />
              ) : null}
            </Section>
          )}

          {/* ── Desktop 3-column grid: Events / Tasks / Recent Emails ────── */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Today's Events */}
            <Section>
              <SectionHeader
                icon={CalendarDays}
                title="Today's Events"
                count={todayEvents.length}
                linkTo="/mail/calendar"
                isUpdating={isEventsRefreshing}
              />
              {eventsLoading ? (
                <div className="flex flex-col gap-2">
                  {['event-skeleton-1', 'event-skeleton-2'].map((key) => (
                    <div key={key} className="bg-muted/50 h-10 animate-pulse rounded-lg" />
                  ))}
                </div>
              ) : calendarScopeMissing ? (
                /* User connected Google but hasn't granted calendar scope — prompt re-auth.
                   callbackURL MUST be absolute (origin-qualified). Relative URLs are
                   resolved against the Better Auth backend origin (api.todus.app) and
                   land the user on api.todus.app/mail/home → 404 after consent. */
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await authClient.linkSocial({
                        provider: 'google',
                        callbackURL: `${window.location.origin}/mail/home`,
                      });
                    } catch (error) {
                      console.error('Failed to start Google reconnect:', error);
                      toast.error('Could not start Google reconnect. Please try again.');
                    }
                  }}
                  className="bg-muted/30 hover:bg-muted/50 flex w-full items-center gap-3 rounded-lg border border-dashed px-4 py-3.5 text-left transition-colors"
                >
                  <CalendarDays className="text-muted-foreground h-5 w-5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">Allow calendar access</p>
                    <p className="text-muted-foreground text-[12px]">
                      Grant the calendar permission to see today&apos;s events.
                    </p>
                  </div>
                  <ExternalLink className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                </button>
              ) : todayEvents.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-3 text-center">
                  <CalendarDays className="text-muted-foreground/40 h-7 w-7" />
                  <p className="text-muted-foreground text-[13px]">No events today</p>
                </div>
              ) : (
                <div className="divide-border/60 flex flex-col divide-y">
                  {todayEvents.map((event) => (
                    <CalendarEventRow key={event.id} event={event} />
                  ))}
                </div>
              )}
            </Section>

            {/* Due Tasks */}
            <Section>
              <SectionHeader
                icon={CheckSquare2}
                title="Due Tasks"
                count={todayTasks.length}
                linkTo="/mail/tasks"
                isUpdating={isTasksRefreshing}
              />
              {tasksLoading ? (
                <div className="flex flex-col gap-2">
                  {['task-skeleton-1', 'task-skeleton-2', 'task-skeleton-3'].map((key) => (
                    <div key={key} className="bg-muted/50 h-9 animate-pulse rounded-lg" />
                  ))}
                </div>
              ) : todayTasks.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-3 text-center">
                  <CheckCircle2 className="text-muted-foreground/40 h-7 w-7" />
                  <p className="text-muted-foreground text-[13px]">All caught up!</p>
                  <Button asChild variant="outline" size="sm" className="h-7 text-xs">
                    <Link to="/mail/tasks">
                      <Plus className="mr-1 h-3 w-3" />
                      New task
                    </Link>
                  </Button>
                </div>
              ) : (
                <div className="divide-border/60 flex flex-col divide-y">
                  {todayTasks.map((task) => (
                    <TaskItemCompact
                      key={task.id}
                      task={task}
                      onToggle={() =>
                        updateTask.mutate({
                          id: task.id,
                          data: { status: task.status === 'done' ? 'todo' : 'done' },
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </Section>

            {/* Recent Emails */}
            <Section>
              <SectionHeader
                icon={Mail}
                title="Recent Emails"
                linkTo="/mail/inbox"
                isUpdating={isThreadsRefreshing}
              />
              {threadsQuery.isLoading ? (
                <div className="flex flex-col gap-2">
                  {['mail-skeleton-1', 'mail-skeleton-2', 'mail-skeleton-3'].map((key) => (
                    <div key={key} className="bg-muted/50 h-11 animate-pulse rounded-lg" />
                  ))}
                </div>
              ) : recentThreadIds.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-3 text-center">
                  <Inbox className="text-muted-foreground/40 h-7 w-7" />
                  <p className="text-muted-foreground text-[13px]">Your inbox is empty</p>
                </div>
              ) : (
                <div className="divide-border/60 flex flex-col divide-y">
                  {recentThreadIds.map((id) => (
                    <EmailThreadRow key={id} threadId={id} />
                  ))}
                </div>
              )}
            </Section>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── EmailThreadRow ────────────────────────────────────────────────────────────
// Fetches full thread data per ID to show sender + subject + unread dot

function EmailThreadRow({ threadId }: { threadId: string }) {
  const { data, isLoading } = useThread(threadId);
  const latest = data?.latest;

  if (isLoading) {
    return <div className="bg-muted/50 my-1 h-11 animate-pulse rounded-lg" />;
  }

  if (!latest) return null;

  const sender = latest.sender;
  const senderName = sender?.name || sender?.email || 'Unknown';
  const subject = latest.subject || '(no subject)';
  const time = latest.receivedOn
    ? formatDistanceToNow(new Date(latest.receivedOn), { addSuffix: true })
    : '';

  return (
    <Link
      to={`/mail/inbox?threadId=${encodeURIComponent(threadId)}`}
      className="hover:bg-accent/40 -mx-1 flex items-start gap-3 rounded-lg px-1 py-3 transition-colors"
    >
      {/* Unread dot */}
      <div className="mt-1.5 shrink-0">
        <div
          className={cn('h-2 w-2 rounded-full', latest.unread ? 'bg-primary' : 'bg-transparent')}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p
            className={cn('truncate text-[13px]', latest.unread ? 'font-semibold' : 'font-medium')}
          >
            {senderName}
          </p>
          {time && <p className="text-muted-foreground shrink-0 text-[11px]">{time}</p>}
        </div>
        <p className="text-muted-foreground truncate text-[12px]">{subject}</p>
      </div>
    </Link>
  );
}

function CalendarEventRow({ event }: { event: CalendarEvent }) {
  const timeLabel = event.allDay
    ? 'All day'
    : event.startTime && event.endTime
      ? `${format(new Date(event.startTime), 'h:mm a')} - ${format(new Date(event.endTime), 'h:mm a')}`
      : null;

  const content = (
    <div
      className="border-border bg-card hover:bg-accent/20 flex items-start gap-3 rounded-lg border px-3 py-3 transition-colors"
      style={{ borderLeftColor: event.color, borderLeftWidth: 3 }}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{event.title}</p>
        <p className="text-muted-foreground mt-0.5 truncate text-[11px]">{timeLabel}</p>
        {event.location ? (
          <p className="text-muted-foreground mt-1 truncate text-[11px]">{event.location}</p>
        ) : null}
      </div>
    </div>
  );

  if (event.htmlLink) {
    return (
      <a href={event.htmlLink} target="_blank" rel="noopener noreferrer" className="block">
        {content}
      </a>
    );
  }

  return content;
}

// ─── Briefing trust loop ──────────────────────────────────────────────────────
// Mirrors iOS `HomeView.briefingRowActionMenu` + `EmailService` dismiss/snooze/
// complete helpers. Rows the AI got wrong must be removable, otherwise a bad
// suggestion sits in the briefing forever and the classifier never learns.

type BriefingItemKind = 'open_loop' | 'prepared_action';

const SNOOZE_PRESETS: Array<{ label: string; at: () => Date }> = [
  {
    label: 'Later today',
    at: () => new Date(Date.now() + 4 * 60 * 60 * 1000),
  },
  {
    label: 'Tomorrow morning',
    at: () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    },
  },
  {
    label: 'Next week',
    at: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  },
];

function useBriefingRowActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  // Optimistic hide keyed by `${kind}:${id}` so the row disappears on click and
  // the next briefing refresh reconciles.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  const snoozeOpenLoop = useMutation(trpc.assistant.snoozeOpenLoop.mutationOptions());
  const dismissOpenLoop = useMutation(trpc.assistant.dismissOpenLoop.mutationOptions());
  const dismissPreparedAction = useMutation(trpc.assistant.dismissPreparedAction.mutationOptions());
  const recordFeedback = useMutation(trpc.assistant.recordFeedback.mutationOptions());

  const hide = (kind: BriefingItemKind, id: string) =>
    setHidden((prev) => new Set(prev).add(`${kind}:${id}`));

  const isHidden = (kind: BriefingItemKind, id: string) => hidden.has(`${kind}:${id}`);

  const refreshBriefing = () =>
    void queryClient.invalidateQueries(trpc.assistant.getBriefing.queryFilter());

  /** "Not a reply" / "Not a draft I want" — removes the row and trains the classifier. */
  const dismiss = async (kind: BriefingItemKind, id: string) => {
    hide(kind, id);
    try {
      if (kind === 'open_loop') await dismissOpenLoop.mutateAsync({ openLoopId: id });
      else await dismissPreparedAction.mutateAsync({ actionId: id });
      await recordFeedback.mutateAsync({ targetType: kind, targetId: id, feedback: 'wrong' });
      toast.success('Removed from your briefing');
    } catch (error) {
      console.error('Failed to dismiss briefing item:', error);
      toast.error("Couldn't remove that item");
    } finally {
      refreshBriefing();
    }
  };

  /**
   * "Mark done" — the user handled it elsewhere, so record `completed` rather
   * than `wrong`. Prepared actions have no done state server-side; iOS treats
   * that as a soft dismiss with `completed` feedback, and so do we.
   */
  const markDone = async (kind: BriefingItemKind, id: string) => {
    hide(kind, id);
    try {
      if (kind === 'prepared_action') await dismissPreparedAction.mutateAsync({ actionId: id });
      await recordFeedback.mutateAsync({ targetType: kind, targetId: id, feedback: 'completed' });
      toast.success('Marked done');
    } catch (error) {
      console.error('Failed to complete briefing item:', error);
      toast.error("Couldn't mark that done");
    } finally {
      refreshBriefing();
    }
  };

  /**
   * Snooze until a preset. Prepared actions have no backend snooze — iOS falls
   * back to a dismiss with `helpful` feedback so the suggestion isn't
   * downweighted; same behavior here.
   */
  const snooze = async (kind: BriefingItemKind, id: string, until: Date) => {
    hide(kind, id);
    try {
      if (kind === 'open_loop') {
        await snoozeOpenLoop.mutateAsync({ openLoopId: id, until });
      } else {
        await dismissPreparedAction.mutateAsync({ actionId: id });
        await recordFeedback.mutateAsync({ targetType: kind, targetId: id, feedback: 'helpful' });
      }
      toast.success('Snoozed');
    } catch (error) {
      console.error('Failed to snooze briefing item:', error);
      toast.error("Couldn't snooze that item");
    } finally {
      refreshBriefing();
    }
  };

  return { isHidden, dismiss, markDone, snooze };
}

function BriefingRowMenu({
  kind,
  id,
  actions,
}: {
  kind: BriefingItemKind;
  id: string;
  actions: ReturnType<typeof useBriefingRowActions>;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // The row itself is a Link; stop the click from navigating.
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          aria-label="Briefing item actions"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -mr-1 shrink-0 rounded p-1 focus-visible:outline-none focus-visible:ring-1"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.preventDefault()}>
        <DropdownMenuItem onSelect={() => void actions.markDone(kind, id)}>
          <CheckCircle2 className="mr-2 h-3.5 w-3.5" /> Mark done
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Clock className="mr-2 h-3.5 w-3.5" /> Snooze
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {SNOOZE_PRESETS.map((preset) => (
              <DropdownMenuItem
                key={preset.label}
                onSelect={() => void actions.snooze(kind, id, preset.at())}
              >
                {preset.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive focus:text-destructive"
          onSelect={() => void actions.dismiss(kind, id)}
        >
          <XCircle className="mr-2 h-3.5 w-3.5" />
          {kind === 'prepared_action' ? 'Not a draft I want' : 'Not a reply'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function briefingThreadHref(
  item: AssistantBriefing['needsYou'][number] | AssistantBriefing['prepared'][number],
) {
  const connectionId =
    'connectionId' in item
      ? item.connectionId
      : item.evidence.find((entry) => entry.kind === 'thread' && entry.id === item.threadId)
          ?.connectionId;
  return item.threadId && connectionId
    ? `/mail/inbox?threadId=${encodeURIComponent(qualifyThreadId(connectionId, item.threadId))}`
    : null;
}

function AssistantBriefingBlock({ briefing }: { briefing: AssistantBriefing }) {
  const rowActions = useBriefingRowActions();
  const priorityCards = [
    briefing.today.urgentReply
      ? {
          title: 'Urgent reply',
          detail: briefing.today.urgentReply.title,
          href: briefingThreadHref(briefing.today.urgentReply),
        }
      : null,
    briefing.today.topTask
      ? {
          title: 'Top task',
          detail: briefing.today.topTask.title,
          href: '/mail/tasks',
        }
      : null,
    briefing.today.nextEvent
      ? {
          title: 'Next event',
          detail: briefing.today.nextEvent.title,
          href: `/mail/meetings/${briefing.today.nextEvent.id}`,
        }
      : null,
  ].filter(Boolean) as Array<{ title: string; detail: string; href: string | null }>;

  type BriefingQueueItem =
    | AssistantBriefing['needsYou'][number]
    | AssistantBriefing['prepared'][number];

  const queueSources: Array<{
    title: string;
    kind: BriefingItemKind;
    items: BriefingQueueItem[];
    empty: string;
  }> = [
    {
      title: 'Needs You',
      kind: 'open_loop',
      items: briefing.needsYou,
      empty: 'No reply or decision blockers right now.',
    },
    {
      title: 'Waiting On',
      kind: 'open_loop',
      items: briefing.waitingOn,
      empty: 'Nothing currently tracked as waiting on someone else.',
    },
    {
      title: 'Prepared',
      kind: 'prepared_action',
      items: briefing.prepared,
      empty: 'No prepared drafts or actions waiting for approval.',
    },
  ];

  // Rows the user just actioned stay hidden until the refetch lands.
  const groupedQueues = queueSources.map((section) => ({
    ...section,
    items: section.items.filter((item) => !rowActions.isHidden(section.kind, item.id)),
  }));

  return (
    <div className="space-y-4">
      {priorityCards.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-3">
          {priorityCards.map((card) => {
            const content = (
              <div className="border-border/60 bg-muted/20 rounded-lg border px-3 py-3">
                <p className="text-muted-foreground text-[10px] font-semibold uppercase tracking-[0.1em]">
                  {card.title}
                </p>
                <p className="text-foreground mt-1 text-[13px] font-medium tracking-[-0.01em]">
                  {card.detail}
                </p>
              </div>
            );

            return card.href ? (
              <Link key={card.title} to={card.href} className="block">
                {content}
              </Link>
            ) : (
              <div key={card.title}>{content}</div>
            );
          })}
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-3">
        {groupedQueues.map((section) => (
          <div key={section.title} className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-[0.1em]">
                {section.title}
              </p>
              <Badge variant="outline" className="h-5 rounded-full px-1.5 text-[10px]">
                {section.items.length}
              </Badge>
            </div>
            {section.items.length === 0 ? (
              <div className="border-border/60 bg-muted/10 text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-[12px] leading-5">
                {section.empty}
              </div>
            ) : (
              <div className="space-y-2">
                {section.items.slice(0, 3).map((item) => {
                  const href = item.threadId
                    ? briefingThreadHref(item)
                    : item.meetingId
                      ? `/mail/meetings/${item.meetingId}`
                      : null;
                  const body = (
                    <>
                      <div className="min-w-0 flex-1">
                        <p className="text-foreground text-[13px] font-medium tracking-[-0.01em]">
                          {item.title}
                        </p>
                        <p className="text-muted-foreground mt-1 text-[12px] leading-5">
                          {item.summary}
                        </p>
                      </div>
                      <BriefingRowMenu kind={section.kind} id={item.id} actions={rowActions} />
                    </>
                  );
                  const className =
                    'flex items-start gap-2 rounded-lg border border-border/60 bg-muted/15 px-3 py-3';
                  return href ? (
                    <Link key={item.id} to={href} className={className}>
                      {body}
                    </Link>
                  ) : (
                    <div key={item.id} className={className}>
                      {body}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>

      {(briefing.upcomingMeetings.length > 0 || briefing.changedSinceLastTime.length > 0) && (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-[0.1em]">
              Upcoming
            </p>
            <div className="space-y-2">
              {briefing.upcomingMeetings.slice(0, 3).map((meeting) => (
                <Link
                  key={meeting.id}
                  to={`/mail/meetings/${meeting.id}`}
                  className="border-border/60 bg-muted/15 block rounded-lg border px-3 py-3"
                >
                  <p className="text-foreground text-[13px] font-medium tracking-[-0.01em]">
                    {meeting.title}
                  </p>
                  <p className="text-muted-foreground mt-1 text-[12px] leading-5">
                    {format(new Date(meeting.startsAt), 'PPp')}
                  </p>
                </Link>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-[0.1em]">
              Changed Since Last Time
            </p>
            <div className="space-y-2">
              {briefing.changedSinceLastTime.slice(0, 4).map((item) => (
                <div
                  key={`${item.type}-${item.id}`}
                  className="border-border/60 bg-muted/15 rounded-lg border px-3 py-3"
                >
                  <p className="text-foreground text-[13px] font-medium tracking-[-0.01em]">
                    {item.title}
                  </p>
                  <p className="text-muted-foreground mt-1 text-[12px] leading-5">{item.summary}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
