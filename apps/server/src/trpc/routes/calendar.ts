/**
 * Google Calendar tRPC router.
 *
 * Uses the user's stored Google OAuth refresh token to call the
 * Google Calendar REST API v3 directly (no extra npm package needed —
 * `google-auth-library`'s OAuth2Client already handles auto-refresh).
 *
 * Exposed procedures:
 *   calendar.events — list events for a given time window
 *   calendar.calendars — list the user's calendar list (for multi-cal support)
 *   calendar.calendarsMulti — list calendars across ALL google connections, grouped
 *   calendar.eventsMulti — list events across multiple connections in parallel
 *   calendar.createEvent / updateEvent / deleteEvent — write operations
 *     (optional `connectionId` targets a specific user-owned connection's calendar)
 */
import { activeConnectionProcedure, multiConnectionProcedure, router } from '../trpc';
import { freeBusyInputSchema, readFreeBusyResult } from './calendar-free-busy';
import { collectAllPages } from './calendar-pagination';
import { getZeroDB } from '../../lib/server-utils';
import { OAuth2Client } from 'google-auth-library';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Returns a fresh OAuth2Client pre-loaded with the connection's refresh token.
 * Calling `getAccessToken()` on the returned client will auto-refresh if needed.
 */
export function buildAuthClient(refreshToken: string): OAuth2Client {
  const auth = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: refreshToken });
  return auth;
}

/**
 * Resolve the connection a write/read should target. When `connectionId` is
 * provided and differs from the active one, look it up scoped to the current
 * user via `findUserConnection` (so a client can only ever reach its own
 * connections — no IDOR). Omitted `connectionId` falls back to the active
 * connection (backward compatible). Throws NOT_FOUND when the id doesn't
 * resolve to one of the user's connections, so a bad id never silently acts on
 * the active calendar.
 */
async function resolveTargetConnection<T extends { id: string }>(
  ctx: { sessionUser: { id: string }; activeConnection: T },
  connectionId: string | undefined,
): Promise<T> {
  if (!connectionId || connectionId === ctx.activeConnection.id) {
    return ctx.activeConnection;
  }
  const db = await getZeroDB(ctx.sessionUser.id);
  const found = (await db.findUserConnection(connectionId)) as T | null | undefined;
  if (!found) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Connection not found',
    });
  }
  return found;
}

/**
 * Wraps a Google Calendar REST fetch with auth.
 * Throws TRPC UNAUTHORIZED if the connection has no refresh token,
 * or INTERNAL_SERVER_ERROR on fetch failures.
 */
/** Returned when the user's Google token lacks the `calendar.readonly` scope. */
export class CalendarScopeMissingError extends Error {
  constructor() {
    super('Calendar scope missing');
  }
}

async function calendarFetch<T>(
  auth: OAuth2Client,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const { token } = await auth.getAccessToken();
  if (!token)
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Could not refresh Google token' });

  const url = new URL(`https://www.googleapis.com/calendar/v3${path}`);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    if (res.status === 401)
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Google Calendar access denied' });
    // 403 typically means the token doesn't have the calendar scope yet
    // (user authenticated before we added calendar.readonly). Signal this specially
    // so the caller can prompt a re-auth rather than surfacing a generic error.
    if (res.status === 403) throw new CalendarScopeMissingError();
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `Google Calendar API error: ${res.status}`,
    });
  }

  return res.json() as Promise<T>;
}

/**
 * Fetch every Google list page with a defensive cap. Google Calendar list
 * endpoints default to partial pages and return `nextPageToken`; ignoring it
 * silently hid calendars and busy users' events from native clients.
 */
export async function calendarFetchAllPages<T>(
  auth: OAuth2Client,
  path: string,
  params: Record<string, string>,
  maxItems?: number,
  onIncomplete?: () => void,
): Promise<T[]> {
  const maxPages = 20;
  return collectAllPages(
    (pageToken) =>
      calendarFetch<{ items?: T[]; nextPageToken?: string }>(
        auth,
        path,
        pageToken ? { ...params, pageToken } : params,
      ),
    {
      maxPages,
      maxItems,
      onRepeatedToken: () => {
        onIncomplete?.();
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Calendar results are incomplete. Try again.',
        });
      },
      onPageCap: () => {
        onIncomplete?.();
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Calendar results exceeded the safe page limit.',
        });
      },
    },
  );
}

/**
 * Wraps a Google Calendar REST mutation (POST/PATCH/DELETE).
 * Same auth + 401/403 handling as `calendarFetch`, but takes a method and JSON body.
 */
export async function calendarFetchJSON<T>(
  auth: OAuth2Client,
  path: string,
  options: {
    method: 'POST' | 'PATCH' | 'DELETE' | 'PUT';
    body?: unknown;
    params?: Record<string, string>;
    etag?: string;
  },
): Promise<T | null> {
  const { token } = await auth.getAccessToken();
  if (!token)
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Could not refresh Google token' });

  const url = new URL(`https://www.googleapis.com/calendar/v3${path}`);
  for (const [k, v] of Object.entries(options.params ?? {})) {
    url.searchParams.set(k, v);
  }

  const res = await fetch(url.toString(), {
    method: options.method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.etag ? { 'If-Match': options.etag } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    if (res.status === 401)
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Google Calendar access denied' });
    if (res.status === 403) throw new CalendarScopeMissingError();
    if (res.status === 412)
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'This event changed elsewhere. Try again to use its latest version.',
      });
    if (res.status === 404)
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Calendar event not found' });
    const errorBody = await res.text().catch(() => '');
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `Google Calendar API error: ${res.status} ${errorBody}`,
    });
  }

  // DELETE returns 204 no content
  if (res.status === 204) return null;
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface GCalAttendee {
  email: string;
  displayName?: string;
  responseStatus?: string;
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  resource?: boolean;
  comment?: string;
  additionalGuests?: number;
}

interface GCalEvent {
  id: string;
  etag?: string;
  recurringEventId?: string;
  recurrence?: string[];
  attendeesOmitted?: boolean;
  guestsCanModify?: boolean;
  summary?: string;
  description?: string;
  location?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  status?: string;
  htmlLink?: string;
  colorId?: string;
  organizer?: { email: string; displayName?: string; self?: boolean };
  attendees?: GCalAttendee[];
}

function calendarEventDetails(event: GCalEvent) {
  return {
    attendees: (event.attendees ?? []).map((attendee) => ({
      email: attendee.email,
      displayName: attendee.displayName ?? null,
      responseStatus: attendee.responseStatus ?? 'needsAction',
      self: attendee.self ?? false,
      organizer: attendee.organizer ?? false,
    })),
    attendeesOmitted: event.attendeesOmitted ?? false,
    guestsCanModify: event.guestsCanModify ?? false,
    recurringEventId: event.recurringEventId ?? null,
    isRecurringMaster: !!event.recurrence?.length && !event.recurringEventId,
  };
}

function assertOccurrenceTarget(event: GCalEvent, eventId: string, occurrenceOnly?: boolean) {
  if (
    event.id !== eventId ||
    (occurrenceOnly && event.recurrence?.length && !event.recurringEventId)
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Choose a single occurrence of this event.',
    });
  }
}

function assertEventEditable(event: GCalEvent) {
  if (!event.organizer?.self && !event.guestsCanModify) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only the organizer can change this event. You can still reply to the invitation.',
    });
  }
}

/** Keep RSVP and optional/resource details when the organizer changes guests. */
function writableAttendee(attendee: GCalAttendee) {
  return {
    email: attendee.email,
    displayName: attendee.displayName,
    responseStatus: attendee.responseStatus,
    optional: attendee.optional,
    resource: attendee.resource,
    comment: attendee.comment,
    additionalGuests: attendee.additionalGuests,
  };
}

const attendeeInputSchema = z.object({
  email: z.string().trim().email(),
  displayName: z.string().optional(),
});
const attendeeChangesSchema = z.object({
  add: z.array(z.string().trim().email()).max(200),
  remove: z.array(z.string().trim().email()).max(200),
});

interface GCalCalendar {
  id: string;
  summary: string;
  description?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  primary?: boolean;
  accessRole: string;
}

// Google's colorId → hex mapping (background colors)
const GOOGLE_CALENDAR_COLORS: Record<string, string> = {
  '1': '#a4bdfc',
  '2': '#7ae7bf',
  '3': '#dbadff',
  '4': '#ff887c',
  '5': '#fbd75b',
  '6': '#ffb878',
  '7': '#46d6db',
  '8': '#e1e1e1',
  '9': '#5484ed',
  '10': '#51b749',
  '11': '#dc2127',
};

// ─── Router ───────────────────────────────────────────────────────────────────

export const calendarRouter = router({
  /**
   * List calendar events for a time window.
   * Uses the Google Calendar API `events.list` endpoint on the primary calendar.
   * Falls back to listing all active calendars if the primary calendar scope
   * doesn't cover all events.
   */
  events: activeConnectionProcedure
    .input(
      z.object({
        /** ISO 8601 datetime string — start of range */
        timeMin: z.string(),
        /** ISO 8601 datetime string — end of range */
        timeMax: z.string(),
        /** Optional calendar ID — defaults to "primary" */
        calendarId: z.string().optional().default('primary'),
        /** Max results to return per calendar (capped at 250 by Google) */
        maxResults: z.number().min(1).max(250).optional().default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { activeConnection } = ctx;

      // Only Google connections have Calendar API access
      if (activeConnection.providerId !== 'google') {
        return { events: [], scopeMissing: false };
      }

      if (!activeConnection.refreshToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No refresh token available' });
      }

      const auth = buildAuthClient(activeConnection.refreshToken);

      let eventItems: GCalEvent[];
      try {
        eventItems = await calendarFetchAllPages<GCalEvent>(
          auth,
          `/calendars/${encodeURIComponent(input.calendarId)}/events`,
          {
            timeMin: input.timeMin,
            timeMax: input.timeMax,
            maxResults: String(input.maxResults),
            singleEvents: 'true', // expand recurring events into instances
            orderBy: 'startTime',
          },
          input.maxResults,
        );
      } catch (err) {
        // Token lacks calendar.readonly — tell the frontend to prompt a re-auth
        if (err instanceof CalendarScopeMissingError) return { events: [], scopeMissing: true };
        throw err;
      }

      const events = eventItems
        .filter((e) => e.status !== 'cancelled')
        .flatMap((e) => {
          const startTime = e.start.dateTime ?? e.start.date;
          const endTime = e.end.dateTime ?? e.end.date;
          if (!startTime || !endTime) {
            console.warn('[calendar.events] Skipping event with missing bounds', {
              id: e.id,
              summary: e.summary,
            });
            return [];
          }

          return [
            {
              id: e.id,
              title: e.summary ?? '(No title)',
              description: e.description ?? null,
              location: e.location ?? null,
              // All-day events use `date` (no time); timed events use `dateTime`
              startTime,
              endTime,
              allDay: !e.start.dateTime,
              color: e.colorId ? (GOOGLE_CALENDAR_COLORS[e.colorId] ?? '#5484ed') : '#5484ed',
              htmlLink: e.htmlLink ?? null,
              organizer: e.organizer?.displayName ?? e.organizer?.email ?? null,
              isOrganizer: e.organizer?.self ?? false,
              ...calendarEventDetails(e),
            },
          ];
        });

      return { events, scopeMissing: false };
    }),

  /**
   * List the user's Google Calendar list (for multi-calendar display).
   * Returns only calendars the user can read.
   */
  calendars: activeConnectionProcedure
    .input(
      z
        .object({
          // When set, list calendars for this specific connection instead of the
          // user's default — required so multi-account clients can fetch (and
          // correctly label) each Google account's calendars. Omitted = default
          // connection (backward compatible; the web client passes no input).
          connectionId: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const targetConnection = await resolveTargetConnection(ctx, input?.connectionId);

      if (targetConnection.providerId !== 'google') {
        return { calendars: [], scopeMissing: false };
      }

      if (!targetConnection.refreshToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No refresh token available' });
      }

      const auth = buildAuthClient(targetConnection.refreshToken);

      let calendarItems: GCalCalendar[];
      try {
        calendarItems = await calendarFetchAllPages<GCalCalendar>(auth, '/users/me/calendarList', {
          minAccessRole: 'reader',
          maxResults: '250',
        });
      } catch (err) {
        if (err instanceof CalendarScopeMissingError) return { calendars: [], scopeMissing: true };
        throw err;
      }

      const calendars = calendarItems.map((c) => ({
        id: c.id,
        name: c.summary,
        color: c.backgroundColor ?? '#5484ed',
        primary: c.primary ?? false,
        // Echo the access role so clients know which calendars are writable
        // (owner/writer) vs read-only (reader/freeBusyReader) instead of guessing.
        accessRole: c.accessRole ?? 'reader',
      }));

      return { calendars, scopeMissing: false };
    }),

  /**
   * List calendars across ALL of the user's Google connections, grouped and
   * annotated by connection. Mirrors `calendars` per-connection but lets a
   * multi-account client populate a unified calendar picker in one round-trip
   * (e.g. to pick which connection's calendar a new event should land on).
   *
   * Each group reports its own `scopeMissing` / `error` so one connection that
   * needs re-auth doesn't blank out the others.
   */
  calendarsMulti: multiConnectionProcedure
    .input(
      z
        .object({
          /** Filter to specific connection IDs (omit for all the user's connections). */
          connectionIds: z.array(z.string()).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const { connections } = ctx;
      if (
        input?.connectionIds?.some((id) => !connections.some((connection) => connection.id === id))
      ) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Selected calendar account not found.' });
      }

      const targetConnections = input?.connectionIds
        ? connections.filter((c) => input.connectionIds!.includes(c.id))
        : connections;

      const googleConnections = targetConnections.filter((c) => c.providerId === 'google');

      type CalendarGroup = {
        connectionId: string;
        connectionEmail: string;
        connectionColor: string | null;
        calendars: Array<{
          id: string;
          name: string;
          color: string;
          primary: boolean;
          accessRole: string;
        }>;
        scopeMissing: boolean;
        error: string | null;
      };

      const results = await Promise.allSettled(
        googleConnections.map(async (conn): Promise<CalendarGroup> => {
          try {
            if (!conn.refreshToken)
              throw new Error('Reconnect this Google account to read its calendars.');
            const auth = buildAuthClient(conn.refreshToken);
            const calendarItems = await calendarFetchAllPages<GCalCalendar>(
              auth,
              '/users/me/calendarList',
              { minAccessRole: 'reader', maxResults: '250' },
            );
            return {
              connectionId: conn.id,
              connectionEmail: conn.email,
              connectionColor: conn.color,
              calendars: calendarItems.map((c) => ({
                id: c.id,
                name: c.summary,
                color: c.backgroundColor ?? '#5484ed',
                primary: c.primary ?? false,
                accessRole: c.accessRole ?? 'reader',
              })),
              scopeMissing: false,
              error: null,
            };
          } catch (err) {
            if (err instanceof CalendarScopeMissingError) {
              return {
                connectionId: conn.id,
                connectionEmail: conn.email,
                connectionColor: conn.color,
                calendars: [],
                scopeMissing: true,
                error: null,
              };
            }
            console.error(`[calendar.calendarsMulti] connection=${conn.id} failed:`, err);
            return {
              connectionId: conn.id,
              connectionEmail: conn.email,
              connectionColor: conn.color,
              calendars: [],
              scopeMissing: false,
              error: err instanceof Error ? err.message : 'Unknown error',
            };
          }
        }),
      );

      const groups: CalendarGroup[] = [];
      let anyScopeMissing = false;
      for (const result of results) {
        if (result.status === 'fulfilled') {
          if (result.value.scopeMissing) anyScopeMissing = true;
          groups.push(result.value);
        } else
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Could not read all calendar accounts. Try again.',
          });
      }

      return { groups, scopeMissing: anyScopeMissing };
    }),

  /** Read every selected calendar before suggesting meeting times. No events are created. */
  freeBusy: multiConnectionProcedure.input(freeBusyInputSchema).query(async ({ ctx, input }) => {
    const selection = new Map<string, Set<string>>();
    for (const account of input.accounts) {
      const ids = selection.get(account.connectionId) ?? new Set<string>();
      account.calendarIds.forEach((id) => ids.add(id));
      if (ids.size > 50)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Select at most 50 calendars per account.',
        });
      selection.set(account.connectionId, ids);
    }
    // Validate the entire selection before making any provider calls.
    const accounts = [...selection].map(([id, calendars]) => {
      const connection = ctx.connections.find((item) => item.id === id);
      if (!connection || connection.providerId !== 'google') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Selected Google account not found.' });
      }
      if (!connection.refreshToken) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'Reconnect the selected Google account.',
        });
      }
      return { connection, calendarIds: [...calendars] };
    });
    const results = await Promise.all(
      accounts.map(async ({ connection, calendarIds }) => {
        const response = await calendarFetchJSON<unknown>(
          buildAuthClient(connection.refreshToken!),
          '/freeBusy',
          {
            method: 'POST',
            body: {
              timeMin: input.timeMin,
              timeMax: input.timeMax,
              calendarExpansionMax: 50,
              items: calendarIds.map((id) => ({ id })),
            },
          },
        );
        try {
          return readFreeBusyResult(response, calendarIds, input.timeMin, input.timeMax);
        } catch (error) {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: error instanceof Error ? error.message : 'Availability could not be checked.',
          });
        }
      }),
    );
    return { busy: results.flat(), checkedAt: new Date().toISOString() };
  }),

  /** Fetch calendar events from ALL connections in parallel — for unified calendar view */
  eventsMulti: multiConnectionProcedure
    .input(
      z.object({
        timeMin: z.string(),
        timeMax: z.string(),
        /** Default calendar id used when a connection has no per-connection list in `calendarIds` */
        calendarId: z.string().optional().default('primary'),
        maxResults: z.number().min(1).max(250).optional().default(100),
        /** Filter to specific connection IDs (omit for all) */
        connectionIds: z.array(z.string()).optional(),
        /**
         * Per-connection list of calendar IDs to fetch from.
         * Map of `connectionId -> string[]`. Connections not present in the map
         * fall back to fetching only from `calendarId` (default 'primary').
         * Pass an empty array to skip a connection entirely.
         */
        calendarIds: z.record(z.string(), z.array(z.string())).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { connections } = ctx;

      // Filter to requested connections, or use all
      const targetConnections = input.connectionIds
        ? connections.filter((c) => input.connectionIds!.includes(c.id))
        : connections;

      // Only Google connections support Calendar API
      const googleConnections = targetConnections.filter(
        (c) => c.providerId === 'google' && c.refreshToken,
      );

      // Build the calendar list to fetch per connection. Default to the input's
      // `calendarId` (typically 'primary') if no per-connection list given.
      const buildCalendarList = (connId: string): string[] => {
        const explicit = input.calendarIds?.[connId];
        if (explicit !== undefined) return explicit; // may be empty array → skip
        return [input.calendarId];
      };

      type PerConnResult = {
        connectionId: string;
        connectionEmail: string;
        connectionColor: string | null;
        events: Array<
          {
            id: string;
            title: string;
            description: string | null;
            location: string | null;
            startTime: string;
            endTime: string;
            allDay: boolean;
            color: string;
            htmlLink: string | null;
            organizer: string | null;
            isOrganizer: boolean;
            calendarId: string;
          } & ReturnType<typeof calendarEventDetails>
        >;
        scopeMissing: boolean;
        errors: string[];
        incomplete: string[];
      };

      const results = await Promise.allSettled(
        googleConnections.map(async (conn): Promise<PerConnResult> => {
          const calendarsToFetch = buildCalendarList(conn.id);
          if (calendarsToFetch.length === 0) {
            return {
              connectionId: conn.id,
              connectionEmail: conn.email,
              connectionColor: conn.color,
              events: [],
              scopeMissing: false,
              errors: [],
              incomplete: [],
            };
          }

          const auth = buildAuthClient(conn.refreshToken!);
          let scopeMissing = false;
          const allEvents: PerConnResult['events'] = [];
          const errors: string[] = [];
          const incomplete: string[] = [];

          // Fetch each calendar sequentially per connection to keep the overall
          // request budget reasonable. Cross-connection parallelism is preserved
          // via the outer Promise.allSettled. A failure on one calendar must not
          // discard events already collected from earlier calendars on the same
          // connection — record the error and continue.
          for (const calendarId of calendarsToFetch) {
            try {
              const eventItems = await calendarFetchAllPages<GCalEvent>(
                auth,
                `/calendars/${encodeURIComponent(calendarId)}/events`,
                {
                  timeMin: input.timeMin,
                  timeMax: input.timeMax,
                  maxResults: String(input.maxResults),
                  singleEvents: 'true',
                  orderBy: 'startTime',
                },
                undefined,
                () => incomplete.push(`${conn.email}: ${calendarId}`),
              );

              for (const e of eventItems) {
                if (e.status === 'cancelled') continue;
                const startTime = e.start.dateTime ?? e.start.date;
                const endTime = e.end.dateTime ?? e.end.date;
                if (!startTime || !endTime) continue;

                allEvents.push({
                  id: e.id,
                  title: e.summary ?? '(No title)',
                  description: e.description ?? null,
                  location: e.location ?? null,
                  startTime,
                  endTime,
                  allDay: !e.start.dateTime,
                  color: e.colorId ? (GOOGLE_CALENDAR_COLORS[e.colorId] ?? '#5484ed') : '#5484ed',
                  htmlLink: e.htmlLink ?? null,
                  organizer: e.organizer?.displayName ?? e.organizer?.email ?? null,
                  isOrganizer: e.organizer?.self ?? false,
                  ...calendarEventDetails(e),
                  calendarId,
                });
              }
            } catch (err) {
              errors.push(
                `${calendarId}: ${err instanceof Error ? err.message : 'Could not load events'}`,
              );
              if (err instanceof CalendarScopeMissingError) {
                scopeMissing = true;
                break; // No point trying other calendars on this connection
              }
              // Per-calendar transient failure (e.g. 5xx, 404). Log and keep the
              // partial results from earlier calendars + continue with the rest.
              console.error(
                `[calendar.eventsMulti] connection=${conn.id} calendar=${calendarId} failed:`,
                err,
              );
            }
          }

          return {
            connectionId: conn.id,
            connectionEmail: conn.email,
            connectionColor: conn.color,
            events: allEvents,
            scopeMissing,
            errors,
            incomplete,
          };
        }),
      );

      // Merge results
      const allEvents: Array<
        {
          id: string;
          title: string;
          description: string | null;
          location: string | null;
          startTime: string;
          endTime: string;
          allDay: boolean;
          color: string;
          htmlLink: string | null;
          organizer: string | null;
          isOrganizer: boolean;
          connectionId: string;
          connectionEmail: string;
          connectionColor: string | null;
          calendarId: string;
        } & ReturnType<typeof calendarEventDetails>
      > = [];
      const errors: Array<{ connectionId: string; connectionEmail: string; error: string }> = [];
      let anyScopeMissing = false;
      const incomplete: string[] = [];

      for (const result of results) {
        if (result.status === 'fulfilled') {
          const { connectionId, connectionEmail, connectionColor, events, scopeMissing } =
            result.value;
          if (scopeMissing) anyScopeMissing = true;
          incomplete.push(...result.value.incomplete);
          errors.push(
            ...result.value.errors.map((error) => ({ connectionId, connectionEmail, error })),
          );
          for (const event of events) {
            allEvents.push({ ...event, connectionId, connectionEmail, connectionColor });
          }
        } else {
          const connIndex = results.indexOf(result);
          const conn = googleConnections[connIndex];
          if (conn) {
            errors.push({
              connectionId: conn.id,
              connectionEmail: conn.email,
              error: result.reason instanceof Error ? result.reason.message : 'Unknown error',
            });
          }
        }
      }

      // Sort by start time
      allEvents.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

      return { events: allEvents, errors, incomplete, scopeMissing: anyScopeMissing };
    }),

  // ─── Write procedures ──────────────────────────────────────────────────────
  // All three return `{ scopeMissing: true }` instead of throwing when the
  // user's token lacks the new full `calendar` scope, so the iOS / macOS
  // clients can surface a non-blocking "Reconnect to enable editing" banner.

  /** Create an event on a Google calendar. */
  createEvent: activeConnectionProcedure
    .input(
      z.object({
        // Target a specific (user-owned) connection's calendar instead of the
        // active one. Omitted = active connection (backward compatible).
        connectionId: z.string().optional(),
        calendarId: z.string().default('primary'),
        summary: z.string(),
        description: z.string().optional(),
        location: z.string().optional(),
        start: z.object({
          dateTime: z.string().optional(),
          date: z.string().optional(),
          timeZone: z.string().optional(),
        }),
        end: z.object({
          dateTime: z.string().optional(),
          date: z.string().optional(),
          timeZone: z.string().optional(),
        }),
        attendees: z.array(attendeeInputSchema).optional(),
        colorId: z.string().optional(),
        reminders: z
          .object({
            useDefault: z.boolean().optional(),
            overrides: z
              .array(
                z.object({
                  method: z.enum(['email', 'popup']),
                  minutes: z.number(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const targetConnection = await resolveTargetConnection(ctx, input.connectionId);
      if (targetConnection.providerId !== 'google') {
        return { scopeMissing: false, event: null };
      }
      if (!targetConnection.refreshToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No refresh token available' });
      }

      const auth = buildAuthClient(targetConnection.refreshToken);
      // Strip routing-only fields from the Google event body.
      const { calendarId, ...body } = input;
      delete body.connectionId;

      try {
        const created = await calendarFetchJSON<GCalEvent>(
          auth,
          `/calendars/${encodeURIComponent(calendarId)}/events`,
          {
            method: 'POST',
            body,
            params: input.attendees && input.attendees.length > 0 ? { sendUpdates: 'all' } : {},
          },
        );
        return { scopeMissing: false, event: created };
      } catch (err) {
        if (err instanceof CalendarScopeMissingError) return { scopeMissing: true, event: null };
        throw err;
      }
    }),

  /** Patch (partial-update) an event. Uses events.patch so unspecified fields are preserved. */
  updateEvent: activeConnectionProcedure
    .input(
      z.object({
        // Target a specific (user-owned) connection's calendar instead of the
        // active one. Omitted = active connection (backward compatible).
        connectionId: z.string().optional(),
        calendarId: z.string().default('primary'),
        eventId: z.string(),
        occurrenceOnly: z.boolean().optional(),
        attendeeChanges: attendeeChangesSchema.optional(),
        patch: z.object({
          summary: z.string().optional(),
          description: z.string().optional(),
          location: z.string().optional(),
          start: z
            .object({
              dateTime: z.string().optional(),
              date: z.string().optional(),
              timeZone: z.string().optional(),
            })
            .optional(),
          end: z
            .object({
              dateTime: z.string().optional(),
              date: z.string().optional(),
              timeZone: z.string().optional(),
            })
            .optional(),
          attendees: z.array(attendeeInputSchema).optional(),
          colorId: z.string().optional(),
        }),
        sendUpdates: z.enum(['all', 'externalOnly', 'none']).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const targetConnection = await resolveTargetConnection(ctx, input.connectionId);
      if (targetConnection.providerId !== 'google') {
        return { scopeMissing: false, event: null };
      }
      if (!targetConnection.refreshToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No refresh token available' });
      }

      const auth = buildAuthClient(targetConnection.refreshToken);

      try {
        const path = `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`;
        const current = await calendarFetch<GCalEvent>(auth, path);
        assertOccurrenceTarget(current, input.eventId, input.occurrenceOnly);
        assertEventEditable(current);
        const { attendees: requestedAttendees, ...restPatch } = input.patch;
        const patch: typeof restPatch & { attendees?: ReturnType<typeof writableAttendee>[] } = {
          ...restPatch,
        };
        if (input.attendeeChanges || requestedAttendees) {
          if (!current.organizer?.self || current.attendeesOmitted) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'The full guest list is required and only the organizer can change it.',
            });
          }
          const existing = current.attendees ?? [];
          let desired: GCalAttendee[];
          if (input.attendeeChanges) {
            const remove = new Set(
              input.attendeeChanges.remove.map((email) => email.toLowerCase()),
            );
            desired = existing.filter(
              (attendee) => attendee.organizer || !remove.has(attendee.email.toLowerCase()),
            );
            const known = new Set(desired.map((attendee) => attendee.email.toLowerCase()));
            for (const email of input.attendeeChanges.add) {
              if (!known.has(email.toLowerCase())) {
                desired.push({ email, responseStatus: 'needsAction' });
                known.add(email.toLowerCase());
              }
            }
          } else {
            desired = (requestedAttendees ?? []).map((attendee) => {
              const previous = existing.find(
                (item) => item.email.toLowerCase() === attendee.email.toLowerCase(),
              );
              return {
                ...previous,
                ...attendee,
                displayName: attendee.displayName ?? previous?.displayName,
              };
            });
            for (const organizer of existing.filter((attendee) => attendee.organizer)) {
              if (
                !desired.some(
                  (attendee) => attendee.email.toLowerCase() === organizer.email.toLowerCase(),
                )
              )
                desired.push(organizer);
            }
          }
          patch.attendees = desired.map(writableAttendee);
        }
        const updated = await calendarFetchJSON<GCalEvent>(auth, path, {
          method: 'PATCH',
          body: patch,
          etag: current.etag,
          params: { sendUpdates: input.sendUpdates ?? 'all' },
        });
        return { scopeMissing: false, event: updated };
      } catch (err) {
        if (err instanceof CalendarScopeMissingError) return { scopeMissing: true, event: null };
        throw err;
      }
    }),

  /** Delete an event from a Google calendar. */
  deleteEvent: activeConnectionProcedure
    .input(
      z.object({
        // Target a specific (user-owned) connection's calendar instead of the
        // active one. Omitted = active connection (backward compatible).
        connectionId: z.string().optional(),
        calendarId: z.string().default('primary'),
        eventId: z.string(),
        occurrenceOnly: z.boolean().optional(),
        sendUpdates: z.enum(['all', 'externalOnly', 'none']).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const targetConnection = await resolveTargetConnection(ctx, input.connectionId);
      if (targetConnection.providerId !== 'google') {
        return { scopeMissing: false, success: false };
      }
      if (!targetConnection.refreshToken) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No refresh token available' });
      }

      const auth = buildAuthClient(targetConnection.refreshToken);

      try {
        const path = `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`;
        const current = await calendarFetch<GCalEvent>(auth, path);
        assertOccurrenceTarget(current, input.eventId, input.occurrenceOnly);
        await calendarFetchJSON<null>(auth, path, {
          method: 'DELETE',
          etag: current.etag,
          params: { sendUpdates: input.sendUpdates ?? 'all' },
        });
        return { scopeMissing: false, success: true };
      } catch (err) {
        if (err instanceof CalendarScopeMissingError) return { scopeMissing: true, success: false };
        throw err;
      }
    }),
  respondToEvent: activeConnectionProcedure
    .input(
      z.object({
        connectionId: z.string().optional(),
        calendarId: z.string().default('primary'),
        eventId: z.string(),
        occurrenceOnly: z.boolean().optional(),
        responseStatus: z.enum(['accepted', 'tentative', 'declined']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await resolveTargetConnection(ctx, input.connectionId);
      if (target.providerId !== 'google' || !target.refreshToken) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Connect the Google account invited to this event.',
        });
      }
      const auth = buildAuthClient(target.refreshToken);
      const path = `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`;
      try {
        const current = await calendarFetch<GCalEvent>(auth, path);
        assertOccurrenceTarget(current, input.eventId, input.occurrenceOnly);
        const self = current.attendees?.find(
          (attendee) =>
            attendee.self &&
            !attendee.organizer &&
            attendee.email.toLowerCase() === target.email.toLowerCase(),
        );
        if (!self)
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'This account is not the invited attendee on this calendar.',
          });
        const event = await calendarFetchJSON<GCalEvent>(auth, path, {
          method: 'PATCH',
          etag: current.etag,
          body: {
            attendees: [{ ...writableAttendee(self), responseStatus: input.responseStatus }],
            attendeesOmitted: true,
          },
          params: { sendUpdates: 'all' },
        });
        return { scopeMissing: false, event };
      } catch (error) {
        if (error instanceof CalendarScopeMissingError) return { scopeMissing: true, event: null };
        throw error;
      }
    }),
});
