import {
  Search,
  CalendarIcon,
  CheckCircle2,
  Circle,
  FileText,
  Mail,
  Loader2,
  Plus,
  Pencil,
  Users,
} from 'lucide-react';
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useActiveConnection } from '@/hooks/use-connections';
import { useState, useEffect, useMemo, useRef } from 'react';
import { Link, redirect, useNavigate } from 'react-router';
import { useSearchValue } from '@/hooks/use-search-value';
import { upsertTaskInTaskCaches } from '@/lib/task-cache';
import { useTRPC } from '@/providers/query-provider';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { qualifyThreadId } from '@zero/shared';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { format, isValid } from 'date-fns';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type Task = Outputs['tasks']['list']['tasks'][number];

// Auth guard
export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return {};
}

/**
 * Search scope matches the iOS `GlobalSearchView`, which covers tasks, emails,
 * calendar events and people — plus docs, which web has a surface for.
 */
type Tab = 'all' | 'emails' | 'tasks' | 'events' | 'docs' | 'people';

const PRIORITY_CLASS: Record<string, string> = {
  high: 'bg-red-50 text-red-600 dark:bg-red-950/30 dark:text-red-400',
  medium: 'bg-yellow-50 text-yellow-600 dark:bg-yellow-950/30 dark:text-yellow-400',
  low: 'bg-blue-50 text-blue-600 dark:bg-blue-950/30 dark:text-blue-400',
};

// Simple value-based debounce hook
function useDebounceValue(value: string, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export default function SearchPage() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const searchTerm = query.trim();
  const debouncedQuery = useDebounceValue(searchTerm, 300);
  const isSearchPending = searchTerm !== debouncedQuery;
  const activeConnectionQuery = useActiveConnection();
  const activeConnection = activeConnectionQuery.data;
  const canSearchEmails = activeConnection?.providerId === 'google';

  // Quick-add task state
  const [quickTaskTitle, setQuickTaskTitle] = useState('');
  const quickTaskRef = useRef<HTMLInputElement>(null);

  // Create task mutation — used for inline quick-add from search
  const createTask = useMutation({
    ...trpc.tasks.create.mutationOptions(),
    onSuccess: ({ task }) => {
      upsertTaskInTaskCaches(queryClient, task);
      setQuickTaskTitle('');
      quickTaskRef.current?.focus();
    },
    onError: (err) => {
      // Keep input so user can retry
      console.error('Failed to create task:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to create task. Please try again.');
    },
  });

  const handleQuickTask = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    // Guard against duplicate submissions on rapid Enter presses
    if (createTask.isPending) return;
    const title = quickTaskTitle.trim();
    if (!title) return;
    createTask.mutate({ title, status: 'todo', priority: 'none', dueDate: null, folderId: null });
  };

  // A section is fetched when the "All" tab is active or when it is the active
  // tab. Declared before the queries so every `enabled` uses the same rule.
  const wants = (t: Tab) => tab === 'all' || tab === t;

  // Tasks search
  const { data: tasksData, isLoading: tasksLoading } = useQuery(
    trpc.tasks.list.queryOptions(
      { search: debouncedQuery || undefined, limit: 20 },
      {
        enabled: debouncedQuery.length > 0 && wants('tasks'),
        staleTime: 1000 * 60 * 2,
        refetchOnMount: false,
      },
    ),
  );
  const tasks = tasksData?.tasks ?? [];

  // Email thread search via listThreads with q param
  const threadsQuery = useInfiniteQuery(
    trpc.mail.listThreads.infiniteQueryOptions(
      // The Gmail driver treats an empty folder as a query across mail folders.
      { folder: '', q: debouncedQuery, maxResults: 20 },
      {
        initialCursor: '',
        getNextPageParam: (lastPage) => lastPage?.nextPageToken || undefined,
        enabled: debouncedQuery.length > 0 && wants('emails') && canSearchEmails,
        staleTime: 30 * 1000,
      },
    ),
  );
  const threads = useMemo(() => {
    const seen = new Set<string>();
    return (threadsQuery.data?.pages.flatMap((page) => page.threads) ?? [])
      .filter((thread) => {
        if (seen.has(thread.id)) return false;
        seen.add(thread.id);
        return true;
      })
      .map((thread) => ({
        ...thread,
        id: activeConnection?.id ? qualifyThreadId(activeConnection.id, thread.id) : thread.id,
      }));
  }, [threadsQuery.data, activeConnection?.id]);
  const emailSearchUnavailable =
    activeConnectionQuery.isError || (!activeConnectionQuery.isLoading && !canSearchEmails);

  // Docs — server-side search across title + plaintext mirror.
  const { data: docsData, isLoading: docsLoading } = useQuery(
    trpc.docs.search.queryOptions(
      { query: debouncedQuery },
      {
        enabled: debouncedQuery.length > 0 && wants('docs'),
        staleTime: 1000 * 60 * 2,
      },
    ),
  );
  const docs = docsData?.docs ?? [];

  // Events — Google Calendar has no substring search, so mirror iOS: pull a wide
  // window once (6 months back → 1 year ahead) and filter titles client-side.
  // Cached for 5 min because the window is identical across every query.
  const eventWindow = useMemo(() => {
    const now = new Date();
    const timeMin = new Date(now);
    timeMin.setMonth(timeMin.getMonth() - 6);
    const timeMax = new Date(now);
    timeMax.setFullYear(timeMax.getFullYear() + 1);
    return { timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString() };
  }, []);

  const { data: eventsData, isLoading: eventsLoading } = useQuery(
    trpc.calendar.events.queryOptions(
      { timeMin: eventWindow.timeMin, timeMax: eventWindow.timeMax, maxResults: 250 },
      {
        enabled: debouncedQuery.length > 0 && wants('events'),
        staleTime: 1000 * 60 * 5,
        refetchOnMount: false,
      },
    ),
  );
  const events = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    if (!q) return [];
    return (eventsData?.events ?? [])
      .filter(
        (e) =>
          e.title?.toLowerCase().includes(q) || (e.location?.toLowerCase().includes(q) ?? false),
      )
      .slice(0, 20);
  }, [eventsData, debouncedQuery]);

  // People — senders seen in the inbox, filtered client-side like iOS does over
  // its local thread cache.
  const { data: sendersData, isLoading: sendersLoading } = useQuery(
    trpc.mail.listSenders.queryOptions(
      { folder: 'inbox' },
      {
        enabled: debouncedQuery.length > 0 && wants('people'),
        staleTime: 1000 * 60 * 5,
        refetchOnMount: false,
      },
    ),
  );
  const people = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    if (!q) return [];
    return (sendersData ?? [])
      .filter(
        (s) => s.email.toLowerCase().includes(q) || (s.name?.toLowerCase().includes(q) ?? false),
      )
      .slice(0, 10);
  }, [sendersData, debouncedQuery]);

  const isLoading =
    isSearchPending ||
    (wants('tasks') && tasksLoading) ||
    (wants('emails') && (activeConnectionQuery.isLoading || threadsQuery.isLoading)) ||
    (wants('docs') && docsLoading) ||
    (wants('events') && eventsLoading) ||
    (wants('people') && sendersLoading);

  const showPlaceholder = searchTerm.length === 0;

  const taskCount = tasks.length;
  const emailCount = threads.length;
  const docCount = docs.length;
  const eventCount = events.length;
  const peopleCount = people.length;
  const totalCount = taskCount + emailCount + docCount + eventCount + peopleCount;

  const visibleCount =
    (wants('tasks') ? taskCount : 0) +
    (wants('emails') ? emailCount : 0) +
    (wants('docs') ? docCount : 0) +
    (wants('events') ? eventCount : 0) +
    (wants('people') ? peopleCount : 0);
  const showEmptyState =
    debouncedQuery.length > 0 &&
    !isLoading &&
    visibleCount === 0 &&
    !(wants('emails') && (threadsQuery.isError || emailSearchUnavailable));

  const tabs: Array<{ value: Tab; label: string; count: number }> = [
    { value: 'all', label: 'All', count: totalCount },
    { value: 'emails', label: 'Emails', count: emailCount },
    { value: 'tasks', label: 'Tasks', count: taskCount },
    { value: 'events', label: 'Events', count: eventCount },
    { value: 'docs', label: 'Docs', count: docCount },
    { value: 'people', label: 'People', count: peopleCount },
  ];

  return (
    <div className="bg-background flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b px-6 py-4">
        <h1 className="mb-3 text-xl font-semibold tracking-tight">Search</h1>
        <div className="relative">
          <Search className="text-muted-foreground absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
          <Input
            autoFocus
            placeholder="Search emails, tasks, events, docs, people…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-10 pl-9"
          />
        </div>
      </div>

      {/* Tabs — only shown when there are results */}
      {debouncedQuery.length > 0 && !showPlaceholder && (
        <div className="shrink-0 overflow-x-auto border-b px-4 py-2 sm:px-6">
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
            <TabsList className="h-9 w-max">
              {tabs.map((t) => (
                <TabsTrigger key={t.value} value={t.value} className="px-3 text-xs">
                  {t.label} {t.count > 0 && `(${t.count})`}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      )}

      {/* Results */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {showPlaceholder ? (
          // Initial state — quick-create shortcuts (matches macOS search quick actions)
          <div className="mx-auto w-full max-w-lg pt-6">
            <p className="text-muted-foreground mb-4 text-[11px] font-semibold uppercase tracking-wide">
              Quick Actions
            </p>
            <div className="flex flex-col gap-3">
              {/* Inline quick-add task — type title, press Enter */}
              <div className="bg-card flex items-center gap-3 rounded-xl border px-4 py-3">
                <Plus className="text-muted-foreground h-4 w-4 shrink-0" />
                <Input
                  ref={quickTaskRef}
                  value={quickTaskTitle}
                  onChange={(e) => setQuickTaskTitle(e.target.value)}
                  onKeyDown={handleQuickTask}
                  placeholder="New task… (press Enter to create)"
                  className="h-auto border-0 bg-transparent p-0 text-[13px] shadow-none focus-visible:ring-0"
                  disabled={createTask.isPending}
                />
                {createTask.isPending && (
                  <Loader2 className="text-muted-foreground h-3.5 w-3.5 shrink-0 animate-spin" />
                )}
              </div>

              {/* Compose email — links to compose page */}
              <Button
                variant="outline"
                className="h-auto justify-start gap-3 rounded-xl px-4 py-3 text-left"
                onClick={() => navigate('/mail/compose', { state: { fromApp: true } })}
              >
                <Pencil className="text-muted-foreground h-4 w-4 shrink-0" />
                <span className="text-foreground text-[13px] font-normal">Compose new email…</span>
              </Button>
            </div>

            <p className="text-muted-foreground mt-8 text-center text-[12px]">
              Or type above to search emails, tasks, events, docs and people
            </p>
          </div>
        ) : isLoading ? (
          <div role="status" className="flex h-32 items-center justify-center">
            <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />
            <span className="sr-only">Searching…</span>
          </div>
        ) : showEmptyState ? (
          <div className="flex h-32 flex-col items-center justify-center gap-2 text-center">
            <p className="font-medium">No results for &quot;{debouncedQuery}&quot;</p>
            <p className="text-muted-foreground text-sm">Try a different search term</p>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {/* Emails section */}
            {wants('emails') &&
              (threads.length > 0 || threadsQuery.isError || emailSearchUnavailable) && (
                <section>
                  <p className="text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wide">
                    Emails
                  </p>
                  {emailSearchUnavailable ? (
                    <div
                      role={activeConnectionQuery.isError ? 'alert' : 'status'}
                      className="text-muted-foreground mb-3 text-sm"
                    >
                      <p>
                        {activeConnectionQuery.isError
                          ? 'Could not load your email account.'
                          : 'Email search is available for Gmail accounts. Switch to a Gmail account to search mail.'}
                      </p>
                      {activeConnectionQuery.isError && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-2"
                          disabled={activeConnectionQuery.isFetching}
                          onClick={() => void activeConnectionQuery.refetch()}
                        >
                          Retry
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-muted-foreground mb-3 text-xs">
                      All mail in {activeConnection?.email}. Use in:anywhere to include spam and
                      trash.
                    </p>
                  )}
                  {threadsQuery.isError && !emailSearchUnavailable && (
                    <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                      <p>
                        {threads.length > 0
                          ? 'Could not load emails. Your results are still here.'
                          : 'Could not search emails.'}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={threadsQuery.isFetching}
                        onClick={() =>
                          void (threadsQuery.isFetchNextPageError
                            ? threadsQuery.fetchNextPage()
                            : threadsQuery.refetch())
                        }
                      >
                        {threadsQuery.isFetching ? 'Retrying…' : 'Retry'}
                      </Button>
                    </div>
                  )}
                  <div className="flex flex-col gap-1">
                    {threads.map((thread) => (
                      <EmailResult key={thread.id} thread={thread} />
                    ))}
                  </div>
                  {threadsQuery.hasNextPage && !threadsQuery.isError && !emailSearchUnavailable && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      onClick={() => void threadsQuery.fetchNextPage()}
                      disabled={threadsQuery.isFetching}
                    >
                      {threadsQuery.isFetchingNextPage ? 'Loading…' : 'Load more emails'}
                    </Button>
                  )}
                </section>
              )}

            {/* Tasks section */}
            {wants('tasks') && tasks.length > 0 && (
              <section>
                <p className="text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wide">
                  Tasks
                </p>
                <div className="flex flex-col gap-1">
                  {tasks.map((task) => (
                    <TaskResult key={task.id} task={task} />
                  ))}
                </div>
              </section>
            )}

            {/* Events section */}
            {wants('events') && events.length > 0 && (
              <section>
                <p className="text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wide">
                  Events
                </p>
                <div className="flex flex-col gap-1">
                  {events.map((event) => (
                    <EventResult key={event.id} event={event} />
                  ))}
                </div>
              </section>
            )}

            {/* Docs section */}
            {wants('docs') && docs.length > 0 && (
              <section>
                <p className="text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wide">
                  Docs
                </p>
                <div className="flex flex-col gap-1">
                  {docs.map((docItem) => (
                    <DocResult key={docItem.id} doc={docItem} />
                  ))}
                </div>
              </section>
            )}

            {/* People section */}
            {wants('people') && people.length > 0 && (
              <section>
                <p className="text-muted-foreground mb-2 text-xs font-semibold uppercase tracking-wide">
                  People
                </p>
                <div className="flex flex-col gap-1">
                  {people.map((person) => (
                    <PersonResult key={person.email} person={person} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── EmailResult ────────────────────────────────────────────────────────────

interface EmailResultProps {
  thread: {
    id: string;
    latestSubject?: string | null;
    snippet?: string | null;
    latestReceivedOn?: string | null;
  };
}

function EmailResult({ thread }: EmailResultProps) {
  const [, setSearchValue] = useSearchValue();
  return (
    <Link
      to={`/mail/inbox?threadId=${encodeURIComponent(thread.id)}`}
      onClick={() => setSearchValue({ value: '', highlight: '', folder: '' })}
      className="border-border bg-card hover:bg-accent/20 flex items-start gap-3 rounded-xl border p-3.5 transition-colors"
    >
      <Mail className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{thread.latestSubject || '(no subject)'}</p>
        {thread.snippet && (
          <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">{thread.snippet}</p>
        )}
      </div>
      {thread.latestReceivedOn &&
        (() => {
          const d = new Date(thread.latestReceivedOn);
          return isValid(d) ? (
            <span className="text-muted-foreground shrink-0 text-[11px]">{format(d, 'MMM d')}</span>
          ) : null;
        })()}
    </Link>
  );
}

// ─── TaskResult ─────────────────────────────────────────────────────────────

function TaskResult({ task }: { task: Task }) {
  const isDone = task.status === 'done';

  return (
    <Link
      to="/mail/tasks"
      className={cn(
        'border-border bg-card hover:bg-accent/20 flex items-start gap-3 rounded-xl border p-3.5 transition-colors',
        isDone && 'opacity-60',
      )}
    >
      {isDone ? (
        <CheckCircle2 className="text-primary mt-0.5 h-4 w-4 shrink-0" />
      ) : (
        <Circle className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            'truncate text-sm font-medium',
            isDone && 'text-muted-foreground line-through',
          )}
        >
          {task.title}
        </p>
        {task.description && (
          <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">{task.description}</p>
        )}
        <div className="mt-1.5 flex items-center gap-2">
          {task.priority !== 'none' && (
            <Badge
              variant="secondary"
              className={cn(
                'h-4 rounded border-0 px-1.5 text-[10px] font-medium',
                PRIORITY_CLASS[task.priority] ?? '',
              )}
            >
              {task.priority}
            </Badge>
          )}
          {task.dueDate &&
            (() => {
              const d = new Date(task.dueDate);
              return isValid(d) ? (
                <span className="text-muted-foreground flex items-center gap-1 text-[10px]">
                  <CalendarIcon className="h-3 w-3" />
                  {format(d, 'MMM d')}
                </span>
              ) : null;
            })()}
        </div>
      </div>
    </Link>
  );
}

// ─── EventResult ────────────────────────────────────────────────────────────

type CalendarEvent = Outputs['calendar']['events']['events'][number];

function EventResult({ event }: { event: CalendarEvent }) {
  const start = event.startTime ? new Date(event.startTime) : null;
  const when =
    start && isValid(start) ? format(start, event.allDay ? 'MMM d' : 'MMM d, h:mm a') : null;

  return (
    <Link
      to="/mail/calendar"
      className="border-border bg-card hover:bg-accent/20 flex items-start gap-3 rounded-xl border p-3.5 transition-colors"
    >
      <CalendarIcon className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{event.title || '(untitled event)'}</p>
        {event.location && (
          <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">{event.location}</p>
        )}
      </div>
      {when && <span className="text-muted-foreground shrink-0 text-[11px]">{when}</span>}
    </Link>
  );
}

// ─── DocResult ──────────────────────────────────────────────────────────────

type DocSummary = Outputs['docs']['search']['docs'][number];

function DocResult({ doc }: { doc: DocSummary }) {
  return (
    <Link
      to={`/mail/docs/${doc.id}`}
      className="border-border bg-card hover:bg-accent/20 flex items-start gap-3 rounded-xl border p-3.5 transition-colors"
    >
      <FileText className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{doc.title || 'Untitled'}</p>
        {doc.contentText && (
          <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs">
            {doc.contentText.slice(0, 160)}
          </p>
        )}
      </div>
    </Link>
  );
}

// ─── PersonResult ───────────────────────────────────────────────────────────

type Sender = Outputs['mail']['listSenders'][number];

/**
 * Opens the inbox filtered to that sender. The thread list reads its query from
 * the `useSearchValue` Jotai atom, not the URL, so seed the atom before
 * navigating — a `?q=` link would be silently ignored.
 */
function PersonResult({ person }: { person: Sender }) {
  const navigate = useNavigate();
  const [, setSearchValue] = useSearchValue();

  const openSenderInInbox = () => {
    setSearchValue({ value: `from:${person.email}`, highlight: '', folder: '' });
    navigate('/mail/inbox');
  };

  return (
    <button
      type="button"
      onClick={openSenderInInbox}
      className="border-border bg-card hover:bg-accent/20 focus-visible:ring-ring flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1"
    >
      <Users className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{person.name || person.email}</p>
        {person.name && (
          <p className="text-muted-foreground mt-0.5 truncate text-xs">{person.email}</p>
        )}
      </div>
      <span className="text-muted-foreground shrink-0 text-[11px]">
        {person.threadCount} {person.threadCount === 1 ? 'thread' : 'threads'}
      </span>
    </button>
  );
}
