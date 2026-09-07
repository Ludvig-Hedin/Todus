import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  findAvailability,
  formatAvailability,
  overlapsBusy,
  type AvailabilitySlot,
} from '@/lib/calendar-availability';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Loader2 } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import type { Editor } from '@tiptap/react';

type CalendarSelection = { connectionId: string; calendarIds: string[] };
type AvailabilityQuery = { accounts: CalendarSelection[]; timeMin: string; timeMax: string };
const calendarKey = (account: string, calendar: string) => JSON.stringify([account, calendar]);

export function AvailabilityButton({ editor }: { editor: Editor | null }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const { data: settings } = useSettings();
  const [open, setOpen] = useState(false);
  const [duration, setDuration] = useState(30);
  const [days, setDays] = useState(7);
  const [selectedCalendars, setSelectedCalendars] = useState<string[]>([]);
  const [slots, setSlots] = useState<AvailabilitySlot[]>([]);
  const [selectedSlots, setSelectedSlots] = useState<string[]>([]);
  const [visibleCount, setVisibleCount] = useState(40);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const generation = useRef(0);
  const initialized = useRef(false);
  const snapshot = useRef<{ editor: Editor; document: string; position: number } | null>(null);
  const checkedQuery = useRef<AvailabilityQuery | null>(null);
  const owner = session?.user.id;
  const configuredZone = settings?.settings.timezone;
  let timeZone = configuredZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
  } catch {
    timeZone = 'UTC';
  }
  const currentContext = useRef({ owner, editor, timeZone });
  const calendars = useQuery(
    trpc.calendar.calendarsMulti.queryOptions(undefined, {
      enabled: open && !!owner,
      staleTime: 0,
    }),
  );
  const groups = calendars.data?.groups ?? [];
  const discoveryFailed =
    calendars.isError || groups.some((group) => group.error || group.scopeMissing);

  const clearResults = () => {
    generation.current += 1;
    checkedQuery.current = null;
    setSlots([]);
    setSelectedSlots([]);
    setCheckedAt(null);
    setError(null);
    setPending(false);
    setVisibleCount(40);
  };

  useLayoutEffect(() => {
    currentContext.current = { owner, editor, timeZone };
    generation.current += 1;
    setOpen(false);
    return () => {
      generation.current += 1;
    };
  }, [editor, owner, timeZone]);

  useEffect(() => {
    if (!open || initialized.current || !calendars.data || calendars.isFetching) return;
    initialized.current = true;
    setSelectedCalendars(
      calendars.data.groups.flatMap((group) =>
        group.calendars
          .filter(
            (calendar) =>
              calendar.primary ||
              calendar.accessRole === 'owner' ||
              calendar.accessRole === 'writer',
          )
          .map((calendar) => calendarKey(group.connectionId, calendar.id)),
      ),
    );
  }, [open, calendars.data, calendars.isFetching]);

  const changeOpen = (value: boolean) => {
    clearResults();
    initialized.current = false;
    setSelectedCalendars([]);
    if (value && editor && !editor.isDestroyed) {
      snapshot.current = {
        editor,
        document: JSON.stringify(editor.getJSON()),
        position: editor.state.selection.from,
      };
    } else snapshot.current = null;
    setOpen(value);
  };

  const stillCurrent = (version: number) =>
    generation.current === version &&
    currentContext.current.owner === owner &&
    currentContext.current.editor === editor &&
    currentContext.current.timeZone === timeZone &&
    !!editor &&
    !editor.isDestroyed;

  const checkAvailability = async () => {
    clearResults();
    const version = generation.current;
    if (!owner || discoveryFailed || calendars.isFetching || !selectedCalendars.length) return;
    const accounts = groups
      .map((group) => ({
        connectionId: group.connectionId,
        calendarIds: group.calendars
          .filter((calendar) =>
            selectedCalendars.includes(calendarKey(group.connectionId, calendar.id)),
          )
          .map((calendar) => calendar.id),
      }))
      .filter((group) => group.calendarIds.length);
    if (
      !accounts.length ||
      accounts.length > 10 ||
      accounts.some((account) => account.calendarIds.length > 50)
    ) {
      setError('Select up to 10 accounts and 50 calendars per account.');
      return;
    }
    const start = Date.now();
    const input = {
      accounts,
      timeMin: new Date(start).toISOString(),
      timeMax: new Date(start + days * 86_400_000).toISOString(),
    };
    setPending(true);
    try {
      const result = await queryClient.fetchQuery(
        trpc.calendar.freeBusy.queryOptions(input, { staleTime: 0 }),
      );
      if (!stillCurrent(version)) return;
      checkedQuery.current = input;
      setSlots(findAvailability({ ...input, timeZone, duration, busy: result.busy }));
      setCheckedAt(result.checkedAt);
    } catch (cause) {
      if (stillCurrent(version))
        setError(
          cause instanceof Error ? cause.message : 'Could not check availability. Try again.',
        );
    } finally {
      if (stillCurrent(version)) setPending(false);
    }
  };

  const insertTimes = async () => {
    const input = checkedQuery.current;
    const captured = snapshot.current;
    if (!input || !captured || !selectedSlots.length || pending) return;
    const version = generation.current;
    const chosen = slots.filter((slot) => selectedSlots.includes(slot.start));
    setPending(true);
    setError(null);
    try {
      const result = await queryClient.fetchQuery(
        trpc.calendar.freeBusy.queryOptions(input, { staleTime: 0 }),
      );
      if (!stillCurrent(version)) return;
      if (
        chosen.some(
          (slot) => Date.parse(slot.start) <= Date.now() || overlapsBusy(slot, result.busy),
        )
      ) {
        checkedQuery.current = null;
        setSlots([]);
        setSelectedSlots([]);
        setCheckedAt(null);
        setError('A selected time is no longer free. Check availability again.');
        return;
      }
      if (
        !editor ||
        captured.editor !== editor ||
        JSON.stringify(editor.getJSON()) !== captured.document
      ) {
        setError(
          'Your draft changed. Close this dialog and open it again at the place where you want the times.',
        );
        return;
      }
      const inserted = editor
        .chain()
        .focus()
        .insertContentAt(captured.position, [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: `Would any of these times work? (${timeZone})` }],
          },
          ...chosen.map((slot) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: formatAvailability(slot, timeZone) }],
          })),
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'These times are available now and have not been reserved.' },
            ],
          },
        ])
        .run();
      if (!inserted) throw new Error('Could not add times to this draft. Try again.');
      changeOpen(false);
    } catch (cause) {
      if (stillCurrent(version))
        setError(cause instanceof Error ? cause.message : 'Could not recheck these times.');
    } finally {
      if (stillCurrent(version)) setPending(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        disabled={!editor || !owner}
        onClick={() => changeOpen(true)}
        aria-label="Insert calendar availability"
      >
        <CalendarClock className="size-3.5" />
        <span className="hidden md:inline">Availability</span>
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          showOverlay
          className="flex max-h-[85dvh] w-[calc(100%-2rem)] flex-col gap-4 overflow-hidden sm:max-w-xl"
        >
          <DialogHeader>
            <DialogTitle>Suggest meeting times</DialogTitle>
            <DialogDescription>
              Weekdays, 09:00 to 17:00 in {timeZone}. Times are checked again before insertion. No
              event is booked.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
            <div className="flex gap-3">
              <label className="flex-1 space-y-1 text-sm">
                Meeting length
                <select
                  aria-label="Meeting length"
                  className="bg-background block w-full rounded-md border p-2"
                  value={duration}
                  disabled={pending}
                  onChange={(event) => {
                    clearResults();
                    setDuration(Number(event.target.value));
                  }}
                >
                  {[15, 30, 45, 60].map((value) => (
                    <option key={value} value={value}>
                      {value} minutes
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex-1 space-y-1 text-sm">
                Look ahead
                <select
                  aria-label="Look ahead"
                  className="bg-background block w-full rounded-md border p-2"
                  value={days}
                  disabled={pending}
                  onChange={(event) => {
                    clearResults();
                    setDays(Number(event.target.value));
                  }}
                >
                  {[7, 14].map((value) => (
                    <option key={value} value={value}>
                      Next {value} days
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <fieldset disabled={pending} className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Calendars to check</legend>
              {calendars.isFetching && (
                <p role="status" className="text-sm">
                  Loading calendars…
                </p>
              )}
              {groups.map((group) => (
                <div key={group.connectionId} className="space-y-1">
                  <p className="text-muted-foreground break-all text-xs">{group.connectionEmail}</p>
                  {group.calendars.map((calendar) => {
                    const key = calendarKey(group.connectionId, calendar.id);
                    return (
                      <label key={key} className="flex items-center gap-2 py-1 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedCalendars.includes(key)}
                          onChange={(event) => {
                            clearResults();
                            setSelectedCalendars((current) =>
                              event.target.checked
                                ? [...current, key]
                                : current.filter((item) => item !== key),
                            );
                          }}
                        />
                        <span className="min-w-0 break-words">{calendar.name}</span>
                      </label>
                    );
                  })}
                  {(group.error || group.scopeMissing) && (
                    <p className="text-destructive text-sm dark:text-red-400">
                      Reconnect this account in Calendar settings to check its availability.
                    </p>
                  )}
                </div>
              ))}
              {!calendars.isFetching && !discoveryFailed && !groups.length && (
                <p className="text-sm">Connect a Google calendar in Settings first.</p>
              )}
            </fieldset>
            {discoveryFailed && (
              <div role="alert" className="text-destructive text-sm dark:text-red-400">
                Some calendars could not be loaded. Availability is paused until all accounts can be
                read.
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => {
                    clearResults();
                    initialized.current = false;
                    void calendars.refetch();
                  }}
                >
                  Retry calendars
                </Button>
              </div>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={
                pending || calendars.isFetching || discoveryFailed || !selectedCalendars.length
              }
              onClick={() => void checkAvailability()}
            >
              Check availability
            </Button>
            {error && (
              <p role="alert" className="text-destructive text-sm dark:text-red-400">
                {error}
              </p>
            )}
            {pending && (
              <p role="status" className="flex items-center gap-2 text-sm">
                <Loader2 className="size-4 animate-spin" />
                Checking calendars…
              </p>
            )}
            {checkedAt && !pending && (
              <p className="text-muted-foreground text-xs">
                {slots.length
                  ? 'Choose up to 5 times. Only selected calendars were checked.'
                  : 'No free times in this range. Try a shorter meeting or a longer range.'}
              </p>
            )}
            <div className="space-y-1">
              {slots.slice(0, visibleCount).map((slot) => (
                <label
                  key={slot.start}
                  className="hover:bg-muted flex items-center gap-2 rounded-md p-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={selectedSlots.includes(slot.start)}
                    disabled={
                      pending || (!selectedSlots.includes(slot.start) && selectedSlots.length >= 5)
                    }
                    onChange={(event) =>
                      setSelectedSlots((current) =>
                        event.target.checked
                          ? [...current, slot.start]
                          : current.filter((item) => item !== slot.start),
                      )
                    }
                  />
                  {formatAvailability(slot, timeZone)}
                </label>
              ))}
              {slots.length > visibleCount && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setVisibleCount((count) => count + 40)}
                >
                  Show more times ({slots.length - visibleCount} remaining)
                </Button>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={pending || !selectedSlots.length || !checkedAt}
              onClick={() => void insertTimes()}
            >
              Insert {selectedSlots.length || ''} {selectedSlots.length === 1 ? 'time' : 'times'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
