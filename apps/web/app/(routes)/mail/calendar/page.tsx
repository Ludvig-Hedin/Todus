/**
 * Calendar page — tasks + Google Calendar events with full Day/Week/Month/Year
 * surface powered by `<CalendarGrid>` (matches the macOS calendar parity).
 *
 * Left panel: month picker + week overview + (optional) Google Calendar reconnect CTA.
 * Right panel: segmented Day/Week/Month/Year switcher → `<CalendarGrid>`.
 * If the user's Google token lacks `calendar.readonly`, a "Connect Google Calendar"
 * prompt appears in the left rail; the grid still renders (showing tasks only).
 *
 * View mode persists to localStorage('calendar.viewMode').
 */
import {
  type EventFormValues,
  buildCreatePayload,
  buildUpdatePatch,
  buildAttendeeChanges,
  eventToFormValues,
  emptyFormValues,
} from '@/lib/calendar-event-form';
import {
  format,
  isSameDay,
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  addDays,
  isToday,
  startOfMonth,
  startOfYear,
  endOfYear,
} from 'date-fns';
import {
  CalendarIcon,
  Plus,
  RefreshCw,
  Loader2,
  CalendarDays,
  CalendarRange,
  LayoutGrid,
  Grid3X3,
  List,
  X,
} from 'lucide-react';
import {
  EventEditDialog,
  type EventDialogMode,
  type EventResponseStatus,
} from '@/components/calendar/event-edit-dialog';
import {
  CalendarGrid,
  eventDaysInRange,
  type CalendarGridMode,
} from '@/components/calendar/calendar-grid';
import { BackgroundRefreshIndicator } from '@/components/ui/background-refresh-indicator';
import { Sheet, SheetContent, SheetTitle, SheetClose } from '@/components/ui/sheet';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { useCalendarVisibility } from '@/lib/calendar-visibility';
import { upsertTaskInTaskCaches } from '@/lib/task-cache';
import { Separator } from '@/components/ui/separator';
import { useTRPC } from '@/providers/query-provider';
import { redirect, useNavigate } from 'react-router';
import { Calendar } from '@/components/ui/calendar';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type CalendarEvent = Outputs['calendar']['eventsMulti']['events'][number];

function calendarEventKey(event: CalendarEvent): string {
  return JSON.stringify([event.connectionId, event.calendarId, event.id]);
}

// Auth guard
export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return {};
}

const VIEW_MODE_KEY = 'calendar.viewMode';
const VIEW_MODES: readonly CalendarGridMode[] = ['day', 'week', 'month', 'year', 'list'] as const;
const VIEW_MODE_ICONS: Record<CalendarGridMode, typeof CalendarDays> = {
  day: CalendarDays,
  week: CalendarRange,
  month: LayoutGrid,
  year: Grid3X3,
  list: List,
};
const VIEW_MODE_LABELS: Record<CalendarGridMode, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  year: 'Year',
  list: 'List',
};
/** How far ahead the agenda reads — keep in sync with `AGENDA_DAYS` in CalendarGrid. */
const AGENDA_DAYS = 60;

function readViewModePref(): CalendarGridMode {
  if (typeof window === 'undefined') return 'week';
  try {
    const raw = localStorage.getItem(VIEW_MODE_KEY);
    if (raw && (VIEW_MODES as readonly string[]).includes(raw)) {
      return raw as CalendarGridMode;
    }
  } catch {
    // ignore (private mode)
  }
  return 'week';
}

export default function CalendarPage() {
  const navigate = useNavigate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [calendarSidebarOpen, setCalendarSidebarOpen] = useState(false);
  // The mini-calendar month can be browsed without changing the selected day.
  const [displayMonth, setDisplayMonth] = useState<Date>(new Date());
  const [viewMode, setViewModeState] = useState<CalendarGridMode>(() => readViewModePref());
  const setViewMode = useCallback((mode: CalendarGridMode) => {
    setViewModeState(mode);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(VIEW_MODE_KEY, mode);
      } catch {
        // ignore
      }
    }
  }, []);

  // Inline quick-add state
  const [quickAdd, setQuickAdd] = useState('');
  const quickAddRef = useRef<HTMLInputElement>(null);

  // ── Tasks ──────────────────────────────────────────────────────────────────
  const tasksQuery = useQuery(
    trpc.tasks.list.queryOptions(
      { limit: 500 },
      {
        staleTime: 1000 * 60 * 5,
        refetchOnMount: false,
      },
    ),
  );
  const { data: tasksData, isLoading: tasksLoading, isFetching: isFetchingTasks } = tasksQuery;
  const tasks = useMemo(() => tasksData?.tasks ?? [], [tasksData]);

  // ── Google Calendar events ─────────────────────────────────────────────────
  // Fetch every day the grid renders, including adjacent-month cells.
  // The sidebar follows the selected week to keep the fetch window bounded.
  const selectedWeekStart = startOfWeek(selectedDate, { weekStartsOn: 1 }).getTime();
  const selectedWeekEnd = endOfWeek(selectedDate, { weekStartsOn: 1 }).getTime();
  const { eventsTimeMin, eventsTimeMax } = useMemo(() => {
    let rangeStart = startOfDay(selectedDate);
    let rangeEnd = endOfDay(selectedDate);
    if (viewMode === 'year') {
      rangeStart = startOfYear(selectedDate);
      rangeEnd = endOfYear(selectedDate);
    } else if (viewMode === 'list') {
      rangeEnd = addDays(rangeStart, AGENDA_DAYS);
    } else if (viewMode === 'week') {
      rangeStart = startOfWeek(selectedDate, { weekStartsOn: 1 });
      rangeEnd = endOfWeek(selectedDate, { weekStartsOn: 1 });
    } else if (viewMode === 'month') {
      rangeStart = startOfWeek(startOfMonth(selectedDate), { weekStartsOn: 1 });
      rangeEnd = endOfDay(addDays(rangeStart, 41));
    }
    return {
      eventsTimeMin: new Date(Math.min(rangeStart.getTime(), selectedWeekStart)).toISOString(),
      eventsTimeMax: new Date(Math.max(rangeEnd.getTime(), selectedWeekEnd)).toISOString(),
    };
  }, [viewMode, selectedDate, selectedWeekStart, selectedWeekEnd]);

  // Keep shared-calendar visibility consistent across accounts and Settings.
  const { isHidden, toggle: toggleCalendar } = useCalendarVisibility();
  const calendarGroupsQuery = useQuery(
    trpc.calendar.calendarsMulti.queryOptions(undefined, {
      staleTime: 1000 * 60 * 10,
      refetchOnMount: false,
    }),
  );
  const { data: calendarGroupsData, isLoading: calendarGroupsLoading } = calendarGroupsQuery;
  const calendarIds = useMemo(() => {
    if (!calendarGroupsData) return undefined;
    const ids: Record<string, string[]> = {};
    for (const group of calendarGroupsData.groups) {
      // Failed discovery keeps the endpoint's primary-calendar fallback.
      if (group.error || group.scopeMissing) continue;
      ids[group.connectionId] = group.calendars
        .filter((calendar) => !isHidden(calendar.id))
        .map((calendar) => calendar.id);
    }
    return ids;
  }, [calendarGroupsData, isHidden]);
  const availableCalendars = useMemo(
    () =>
      calendarGroupsData?.groups.flatMap((group) =>
        group.calendars.map((calendar) => ({
          ...calendar,
          connectionId: group.connectionId,
          connectionEmail: group.connectionEmail,
        })),
      ) ?? [],
    [calendarGroupsData],
  );

  const eventsQuery = useQuery(
    trpc.calendar.eventsMulti.queryOptions(
      {
        timeMin: eventsTimeMin,
        timeMax: eventsTimeMax,
        maxResults: 250,
        calendarIds,
      },
      {
        enabled: !calendarGroupsLoading,
        staleTime: 1000 * 60 * 3,
        refetchOnMount: false,
      },
    ),
  );
  const { data: eventsData, isLoading: eventsLoading, isFetching: isFetchingEvents } = eventsQuery;
  const allEvents = useMemo<CalendarEvent[]>(() => eventsData?.events ?? [], [eventsData]);
  // scopeMissing = true means the token lacks calendar.readonly (needs re-auth)
  const scopeMissing = !!(eventsData?.scopeMissing || calendarGroupsData?.scopeMissing);

  // Active-account calendars remain the create-event picker source.
  const calendarsQuery = useQuery(
    trpc.calendar.calendars.queryOptions(undefined, {
      staleTime: 1000 * 60 * 10,
      refetchOnMount: false,
    }),
  );
  const { data: calendarsData } = calendarsQuery;
  const calendars = useMemo(() => calendarsData?.calendars ?? [], [calendarsData]);

  // Only events on visible calendars reach the grid. Events without a
  // calendarId are treated as 'primary'.
  const calendarEvents = useMemo<CalendarEvent[]>(
    () => allEvents.filter((e) => !isHidden(e.calendarId ?? 'primary')),
    [allEvents, isHidden],
  );

  // Keep displayMonth in sync when selectedDate jumps to a different month
  // (e.g. user clicked an out-of-month day in the grid). Deps intentionally
  // exclude `displayMonth` — including it would re-fire this effect after the
  // user navigates the picker manually (via onMonthChange) and snap the view
  // back to selectedDate's month, breaking month pagination.
  useEffect(() => {
    if (
      selectedDate.getFullYear() !== displayMonth.getFullYear() ||
      selectedDate.getMonth() !== displayMonth.getMonth()
    ) {
      setDisplayMonth(selectedDate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  // ── Mutations ──────────────────────────────────────────────────────────────
  const createTask = useMutation({
    ...trpc.tasks.create.mutationOptions(),
    onSuccess: ({ task }) => {
      upsertTaskInTaskCaches(queryClient, task);
      setQuickAdd('');
      quickAddRef.current?.focus();
    },
    onError: (err) => {
      console.error('Failed to create task:', err);
      toast.error(err instanceof Error ? err.message : 'Could not add task');
    },
  });

  // ── Event editor (create / edit / delete on the primary calendar) ────────────
  const [eventDialog, setEventDialog] = useState<{
    open: boolean;
    mode: EventDialogMode;
    eventId: string | null;
    calendarId: string;
    connectionId?: string;
    values: EventFormValues;
  }>({
    open: false,
    mode: 'create',
    eventId: null,
    calendarId: 'primary',
    values: emptyFormValues(),
  });

  const [eventWriteError, setEventWriteError] = useState<string | null>(null);
  const showEventWriteError = (message: string) => {
    setEventWriteError(message);
    toast.error(message);
  };

  const editingCalendar = availableCalendars.find(
    (calendar) =>
      calendar.connectionId === eventDialog.connectionId && calendar.id === eventDialog.calendarId,
  );
  const editingEvent = calendarEvents.find(
    (event) =>
      event.id === eventDialog.eventId &&
      event.connectionId === eventDialog.connectionId &&
      event.calendarId === eventDialog.calendarId,
  );
  const selfAttendee = editingEvent?.attendees?.find(
    (attendee) =>
      attendee.self &&
      !attendee.organizer &&
      attendee.email.toLowerCase() === editingEvent.connectionEmail.toLowerCase(),
  );
  const canEditGuests =
    eventDialog.mode === 'create' ||
    (!!editingEvent?.isOrganizer && !editingEvent.attendeesOmitted);
  const canDeleteEvent =
    !!editingEvent &&
    !editingEvent.isRecurringMaster &&
    (editingCalendar?.accessRole === 'owner' || editingCalendar?.accessRole === 'writer');
  const eventReadOnly =
    eventDialog.mode === 'create'
      ? !!calendarsData?.scopeMissing
      : !editingCalendar ||
        !editingEvent ||
        editingEvent.isRecurringMaster ||
        (!editingEvent.isOrganizer && !editingEvent.guestsCanModify) ||
        (editingCalendar.accessRole !== 'owner' && editingCalendar.accessRole !== 'writer');

  const invalidateEvents = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: trpc.calendar.eventsMulti.queryKey() });
    queryClient.invalidateQueries({ queryKey: trpc.calendar.events.queryKey() });
  }, [queryClient, trpc]);

  const createEvent = useMutation({
    ...trpc.calendar.createEvent.mutationOptions(),
    onMutate: () => setEventWriteError(null),
    onSuccess: (result) => {
      if (result.scopeMissing || !result.event) {
        showEventWriteError(
          result.scopeMissing
            ? 'Google Calendar needs write access. Reconnect your account and try again.'
            : 'Event was not created. Your draft is still here.',
        );
        return;
      }
      invalidateEvents();
      setEventDialog((p) => ({ ...p, open: false }));
      toast.success('Event created');
    },
    onError: (err) =>
      showEventWriteError(err instanceof Error ? err.message : 'Could not create event'),
  });

  const updateEvent = useMutation({
    ...trpc.calendar.updateEvent.mutationOptions(),
    onMutate: () => setEventWriteError(null),
    onSuccess: (result) => {
      if (result.scopeMissing || !result.event) {
        showEventWriteError(
          result.scopeMissing
            ? 'Google Calendar needs write access. Reconnect your account and try again.'
            : 'Event was not updated. Your changes are still here.',
        );
        return;
      }
      invalidateEvents();
      setEventDialog((p) => ({ ...p, open: false }));
      toast.success('Event updated');
    },
    onError: (err) =>
      showEventWriteError(err instanceof Error ? err.message : 'Could not update event'),
  });

  const deleteEvent = useMutation({
    ...trpc.calendar.deleteEvent.mutationOptions(),
    onMutate: () => setEventWriteError(null),
    onSuccess: (result) => {
      if (result.scopeMissing || !result.success) {
        showEventWriteError(
          result.scopeMissing
            ? 'Google Calendar needs write access. Reconnect your account and try again.'
            : 'Event was not deleted. Please try again.',
        );
        return;
      }
      invalidateEvents();
      setEventDialog((p) => ({ ...p, open: false }));
      toast.success(
        editingEvent?.isOrganizer ? 'Event deleted' : 'Event removed from your calendar',
      );
    },
    onError: (err) =>
      showEventWriteError(err instanceof Error ? err.message : 'Could not delete event'),
  });

  const respondToEvent = useMutation({
    ...trpc.calendar.respondToEvent.mutationOptions(),
    onMutate: () => setEventWriteError(null),
    onSuccess: (result) => {
      if (result.scopeMissing || !result.event) {
        showEventWriteError(
          'Your reply was not saved. Check Google Calendar access and try again.',
        );
        return;
      }
      invalidateEvents();
      toast.success('Reply sent');
    },
    onError: (error) =>
      showEventWriteError(error instanceof Error ? error.message : 'Could not send your reply'),
  });
  const eventWritePending =
    createEvent.isPending ||
    updateEvent.isPending ||
    deleteEvent.isPending ||
    respondToEvent.isPending;

  // Writable calendars the user can create events on. Read-only calendars
  // (reader / freeBusyReader) are excluded — Google rejects writes to them.
  const writableCalendars = useMemo(
    () => calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer'),
    [calendars],
  );

  // Default create target: the user's primary writable calendar if we know it,
  // else the Google `primary` alias (backward compatible).
  const defaultCreateCalendarId = useMemo(
    () => writableCalendars.find((c) => c.primary)?.id ?? 'primary',
    [writableCalendars],
  );

  const openCreateEvent = useCallback(
    (start?: Date, end?: Date) => {
      if (eventWritePending) return;
      respondToEvent.reset();
      setEventWriteError(null);
      setEventDialog({
        open: true,
        mode: 'create',
        eventId: null,
        calendarId: defaultCreateCalendarId,
        values: emptyFormValues({ start, end }),
      });
    },
    [defaultCreateCalendarId, eventWritePending, respondToEvent.reset],
  );

  const openEditEvent = useCallback(
    (eventId: string) => {
      if (eventWritePending) return;
      const ev = calendarEvents.find((event) => calendarEventKey(event) === eventId);
      if (!ev) return;
      respondToEvent.reset();
      setEventWriteError(null);
      setEventDialog({
        open: true,
        mode: 'edit',
        eventId: ev.id,
        calendarId: ev.calendarId ?? 'primary',
        connectionId: ev.connectionId,
        values: eventToFormValues({
          title: ev.title,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
          allDay: ev.allDay,
          attendees: ev.attendees,
        }),
      });
    },
    [calendarEvents, eventWritePending, respondToEvent.reset],
  );

  const handleSaveEvent = useCallback(
    (values: EventFormValues) => {
      if (eventWritePending) return;
      try {
        if (eventDialog.mode === 'create') {
          createEvent.mutate(buildCreatePayload(values, eventDialog.calendarId));
        } else if (eventDialog.eventId) {
          updateEvent.mutate({
            calendarId: eventDialog.calendarId,
            connectionId: eventDialog.connectionId,
            eventId: eventDialog.eventId,
            patch: buildUpdatePatch(values),
            attendeeChanges: canEditGuests
              ? buildAttendeeChanges(
                  values.attendeeEmails ?? '',
                  eventDialog.values.attendeeEmails ?? '',
                )
              : undefined,
            sendUpdates: 'all',
            occurrenceOnly: true,
          });
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Enter valid event details');
      }
    },
    [
      eventWritePending,
      eventDialog.mode,
      eventDialog.eventId,
      eventDialog.calendarId,
      eventDialog.connectionId,
      eventDialog.values.attendeeEmails,
      canEditGuests,
      createEvent,
      updateEvent,
    ],
  );

  // ── Derived data ───────────────────────────────────────────────────────────

  // Dates that have tasks — for calendar underline highlights
  const datesWithTasks = useMemo(() => {
    const set = new Set<string>();
    for (const task of tasks) {
      if (task.dueDate) set.add(format(new Date(task.dueDate), 'yyyy-MM-dd'));
    }
    return set;
  }, [tasks]);

  // Dates that have calendar events
  const datesWithEvents = useMemo(() => {
    const set = new Set<string>();
    const from = startOfDay(new Date(eventsTimeMin));
    const to = new Date(eventsTimeMax);
    for (const event of calendarEvents) {
      for (const day of eventDaysInRange(event, from, to)) set.add(format(day, 'yyyy-MM-dd'));
    }
    return set;
  }, [calendarEvents, eventsTimeMin, eventsTimeMax]);

  // Selected-week overview (Monday through Sunday).
  const weekDaysOverview = useMemo(() => {
    const start = startOfWeek(selectedDate, { weekStartsOn: 1 });
    return Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      const key = format(day, 'yyyy-MM-dd');
      const dayTasks = tasks.filter((t) => t.dueDate && isSameDay(new Date(t.dueDate), day));
      const hasEvent = datesWithEvents.has(key);
      return { day, tasks: dayTasks, hasEvent };
    });
  }, [tasks, datesWithEvents, selectedDate]);

  const handleQuickAdd = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const title = quickAdd.trim();
    if (!title) return;
    createTask.mutate({
      title,
      status: 'todo',
      priority: 'none',
      dueDate: selectedDate.toISOString(),
      folderId: null,
    });
  };

  const handleConnectGoogleCalendar = useCallback(async () => {
    try {
      await authClient.linkSocial({
        provider: 'google',
        callbackURL: window.location.href,
      });
    } catch (error) {
      console.error('Failed to connect Google Calendar:', error);
      toast.error('Could not connect Google Calendar.');
    }
  }, []);

  // Adapt the tRPC events to CalendarGrid's event shape. CalendarGrid expects
  // optional fields so we just narrow types — the real shape is a strict superset.
  const gridEvents = useMemo(
    () =>
      calendarEvents.map((e) => ({
        id: calendarEventKey(e),
        title: e.title,
        startTime: e.startTime,
        endTime: e.endTime,
        allDay: e.allDay,
        color: e.color,
      })),
    [calendarEvents],
  );

  const selectedDateLabel = isToday(selectedDate) ? 'Today' : format(selectedDate, 'EEEE, MMMM d');
  const isBackgroundRefreshing =
    (!!tasksData && !tasksLoading && isFetchingTasks) ||
    (!!eventsData && !eventsLoading && isFetchingEvents);

  const loadWarnings = [
    ...(calendarGroupsQuery.isError ? ['Could not load your calendars.'] : []),
    ...(calendarsQuery.isError ? ['Could not load calendars for new events.'] : []),
    ...(eventsQuery.isError ? ['Could not load calendar events.'] : []),
    ...(tasksQuery.isError ? ['Could not load tasks.'] : []),
    ...(calendarGroupsData?.groups
      .filter((group) => group.error)
      .map((group) => `Could not load calendars for ${group.connectionEmail}.`) ?? []),
    ...(eventsData?.errors.map(
      (error) => `Could not load some events for ${error.connectionEmail}.`,
    ) ?? []),
    ...(eventsData?.incomplete ?? []).map(
      (calendar) => `Only some events were loaded for ${calendar}.`,
    ),
  ];
  const isRetrying =
    calendarGroupsQuery.isFetching ||
    calendarsQuery.isFetching ||
    eventsQuery.isFetching ||
    tasksQuery.isFetching;

  const calendarSidebar = (
    <div className="flex min-h-0 flex-col overflow-y-auto p-4">
      <Calendar
        mode="single"
        selected={selectedDate}
        onSelect={(d) => d && setSelectedDate(d)}
        month={displayMonth}
        onMonthChange={setDisplayMonth}
        modifiers={{
          hasTasks: (date) => datesWithTasks.has(format(date, 'yyyy-MM-dd')),
          hasEvents: (date) => datesWithEvents.has(format(date, 'yyyy-MM-dd')),
        }}
        modifiersClassNames={{
          hasTasks: 'font-bold underline decoration-primary decoration-2',
          hasEvents: 'ring-1 ring-inset ring-blue-400/60',
        }}
        className="rounded-xl"
      />

      <Separator className="my-3" />

      {/* Quick-add row prefills the selected day. */}
      <div className="bg-card mb-3 flex items-center gap-2 rounded-xl border px-3 py-2">
        {createTask.isPending ? (
          <Loader2 className="text-muted-foreground h-4 w-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <Plus className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
        )}
        <Input
          ref={quickAddRef}
          value={quickAdd}
          onChange={(e) => setQuickAdd(e.target.value)}
          onKeyDown={handleQuickAdd}
          placeholder={`Add for ${isToday(selectedDate) ? 'today' : format(selectedDate, 'MMM d')}…`}
          className="h-auto border-0 bg-transparent p-0 text-[12px] shadow-none focus-visible:ring-0"
          disabled={createTask.isPending}
          aria-label="Add task to selected day"
        />
      </div>

      {/* This week overview */}
      <div>
        <p className="text-muted-foreground mb-2 text-[11px] font-semibold uppercase tracking-wide">
          {isSameDay(new Date(selectedWeekStart), startOfWeek(new Date(), { weekStartsOn: 1 }))
            ? 'This week'
            : `Week of ${format(new Date(selectedWeekStart), 'MMM d')}`}
        </p>
        <div className="flex flex-col gap-0.5">
          {weekDaysOverview.map(({ day, tasks: dayTasks, hasEvent }) => (
            <button
              key={day.toISOString()}
              type="button"
              onClick={() => setSelectedDate(day)}
              className={cn(
                'hover:bg-accent flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors',
                isSameDay(day, selectedDate) && 'bg-accent font-medium',
                isToday(day) && 'text-[var(--mainBlue)]',
              )}
            >
              <span>{format(day, 'EEE, MMM d')}</span>
              <div className="flex items-center gap-1">
                {hasEvent && <span className="h-1.5 w-1.5 rounded-full bg-[var(--mainBlue)]" />}
                {dayTasks.length > 0 && (
                  <Badge variant="secondary" className="h-4 min-w-[1rem] px-1 text-[10px]">
                    {dayTasks.length}
                  </Badge>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Per-calendar visibility toggles. */}
      {availableCalendars.length > 0 && (
        <>
          <Separator className="my-3" />
          <div>
            <p className="text-muted-foreground mb-2 text-[11px] font-semibold uppercase tracking-wide">
              Calendars
            </p>
            <div className="flex flex-col gap-0.5">
              {availableCalendars.map((cal) => {
                const visible = !isHidden(cal.id);
                return (
                  <button
                    key={JSON.stringify([cal.connectionId, cal.id])}
                    type="button"
                    onClick={() => toggleCalendar(cal.id)}
                    aria-pressed={visible}
                    className="hover:bg-accent flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors"
                  >
                    <span
                      className="h-3 w-3 shrink-0 rounded-[4px] border"
                      style={{
                        backgroundColor: visible ? cal.color : 'transparent',
                        borderColor: cal.color,
                      }}
                      aria-hidden
                    />
                    <span
                      className={cn(
                        'flex min-w-0 flex-col',
                        !visible && 'text-muted-foreground line-through',
                      )}
                    >
                      <span className="truncate">{cal.name}</span>
                      {(calendarGroupsData?.groups.length ?? 0) > 1 && (
                        <span className="text-muted-foreground truncate text-[11px]">
                          {cal.connectionEmail}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* Show the scope notice when Google Calendar needs authorization. */}
      {scopeMissing && (
        <>
          <Separator className="my-3" />
          <div className="bg-muted/20 flex flex-col gap-3 rounded-lg border border-dashed px-3 py-3">
            <div className="flex items-start gap-2.5">
              <CalendarIcon className="text-muted-foreground/60 mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-muted-foreground text-[12px] font-medium leading-tight">
                  Google Calendar needs permission
                </p>
                <p className="text-muted-foreground/70 mt-0.5 text-[11px] leading-snug">
                  Re-connect your Google account to grant calendar access.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="w-full text-[12px]"
              onClick={handleConnectGoogleCalendar}
            >
              <RefreshCw className="mr-1.5 h-3 w-3" />
              Connect Google Calendar
            </Button>
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="bg-background flex h-full min-h-0 flex-col overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-6">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[15px] font-semibold">Calendar</h1>
          {isBackgroundRefreshing ? <BackgroundRefreshIndicator label="Updating calendar" /> : null}
          {scopeMissing && (
            <span className="rounded-full bg-yellow-100 px-2 py-0.5 text-[11px] font-medium text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-400">
              Events need permission
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs lg:hidden"
            onClick={() => setCalendarSidebarOpen(true)}
          >
            <CalendarIcon className="mr-1 h-3.5 w-3.5" /> Dates
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-[12px]"
            onClick={() => openCreateEvent()}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> New event
          </Button>
          {/* Day / Week / Month / Year / List switcher — mirrors the iOS segmented control */}
          <div
            className="bg-muted/50 flex items-center gap-0.5 rounded-lg border p-0.5"
            role="group"
            aria-label="Calendar view mode"
          >
            {VIEW_MODES.map((mode) => {
              const Icon = VIEW_MODE_ICONS[mode];
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  aria-pressed={active}
                  aria-label={`${VIEW_MODE_LABELS[mode]} view`}
                  className={cn(
                    'flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors',
                    'focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-1',
                    active
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{VIEW_MODE_LABELS[mode]}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {loadWarnings.length > 0 && (
        <div
          role="alert"
          className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm"
        >
          <div>
            <p className="font-medium">
              Calendar results are incomplete. Empty time may still be busy.
            </p>
            <p className="text-muted-foreground text-xs">{[...new Set(loadWarnings)].join(' ')}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={isRetrying}
            onClick={() => {
              void calendarGroupsQuery.refetch();
              void calendarsQuery.refetch();
              void eventsQuery.refetch();
              void tasksQuery.refetch();
            }}
          >
            {isRetrying ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* ── Left: Calendar picker + week overview ─────────────────────── */}
        <aside className="hidden w-[288px] shrink-0 overflow-y-auto border-r lg:block">
          {calendarSidebar}
        </aside>
        <Sheet open={calendarSidebarOpen} onOpenChange={setCalendarSidebarOpen}>
          <SheetContent
            side="left"
            className="flex w-[320px] max-w-full flex-col gap-0 p-0"
            aria-describedby={undefined}
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <SheetTitle className="text-sm">Dates and calendars</SheetTitle>
              <SheetClose asChild>
                <Button variant="ghost" size="icon" aria-label="Close calendar sidebar">
                  <X className="h-4 w-4" />
                </Button>
              </SheetClose>
            </div>
            {calendarSidebar}
          </SheetContent>
        </Sheet>

        {/* ── Right: Calendar grid (Day / Week / Month / Year) ─────────── */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Selected-day header — kept so users always see what's focused */}
          <div className="flex items-center gap-2 border-b px-6 py-2.5">
            <CalendarIcon className="text-muted-foreground h-4 w-4" />
            <h2 className="text-[14px] font-semibold">{selectedDateLabel}</h2>
          </div>

          <div className="flex-1 overflow-hidden">
            {/* Skeleton while EITHER data set is still loading — previously the
                && gate left an empty grid flicker when events finished first
                but tasks were still in flight. */}
            {calendarGroupsLoading || eventsLoading || tasksLoading ? (
              <div className="flex flex-col gap-2 p-6">
                {['calendar-skeleton-1', 'calendar-skeleton-2', 'calendar-skeleton-3'].map(
                  (key) => (
                    <div key={key} className="bg-muted/50 h-16 animate-pulse rounded-xl" />
                  ),
                )}
              </div>
            ) : (
              <CalendarGrid
                mode={viewMode}
                events={gridEvents}
                tasks={tasks.map((t) => ({
                  id: t.id,
                  title: t.title,
                  dueDate: t.dueDate,
                  status: t.status,
                }))}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onModeChange={setViewMode}
                onCreateAt={(start, end) => openCreateEvent(start, end)}
                onEventClick={openEditEvent}
                onTaskClick={(taskId) =>
                  navigate(`/mail/tasks?taskId=${encodeURIComponent(taskId)}`)
                }
              />
            )}
          </div>
        </div>
      </div>

      <EventEditDialog
        open={eventDialog.open}
        onOpenChange={(open) => {
          if (!eventWritePending) setEventDialog((p) => ({ ...p, open }));
        }}
        mode={eventDialog.mode}
        initialValues={eventDialog.values}
        readOnly={eventReadOnly}
        saving={createEvent.isPending || updateEvent.isPending}
        deleting={deleteEvent.isPending}
        canDelete={canDeleteEvent}
        deleteLabel={editingEvent?.isOrganizer ? 'Delete event' : 'Remove from calendar'}
        error={eventWriteError}
        canEditGuests={canEditGuests}
        recurring={!!editingEvent?.recurringEventId}
        responseStatus={
          respondToEvent.data?.event &&
          respondToEvent.variables?.eventId === eventDialog.eventId &&
          respondToEvent.variables?.connectionId === eventDialog.connectionId &&
          respondToEvent.variables?.calendarId === eventDialog.calendarId
            ? respondToEvent.variables.responseStatus
            : selfAttendee?.responseStatus
        }
        responding={respondToEvent.isPending}
        onRespond={
          selfAttendee && editingEvent && !editingEvent.isRecurringMaster
            ? (responseStatus: EventResponseStatus) => {
                if (eventWritePending) return;
                respondToEvent.mutate({
                  connectionId: editingEvent.connectionId,
                  calendarId: editingEvent.calendarId,
                  eventId: editingEvent.id,
                  occurrenceOnly: true,
                  responseStatus,
                });
              }
            : undefined
        }
        calendars={writableCalendars}
        calendarId={eventDialog.calendarId}
        onCalendarChange={(calendarId) => {
          if (!eventWritePending) setEventDialog((p) => ({ ...p, calendarId }));
        }}
        onSave={handleSaveEvent}
        onDelete={
          eventDialog.eventId
            ? () =>
                deleteEvent.mutate({
                  calendarId: eventDialog.calendarId,
                  connectionId: eventDialog.connectionId,
                  eventId: eventDialog.eventId!,
                  sendUpdates: 'all',
                  occurrenceOnly: true,
                })
            : undefined
        }
      />
    </div>
  );
}
