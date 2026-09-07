/**
 * Pure form <-> Google Calendar payload helpers for the web event editor.
 * No React, no tRPC — fully unit-testable. All-day semantics follow Google:
 * `end.date` is EXCLUSIVE, so the UI's inclusive end date is +1 day on write
 * and -1 day on read.
 */
import { addDays, format, parseISO } from 'date-fns';
import { z } from 'zod';

export interface EventFormValues {
  title: string;
  allDay: boolean;
  startDate: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endDate: string; // YYYY-MM-DD (inclusive, as shown to the user)
  endTime: string; // HH:mm
  location: string;
  description: string;
  attendeeEmails?: string;
}

export interface EventTimePart {
  dateTime?: string;
  date?: string;
  timeZone?: string;
}

const DATE_FMT = 'yyyy-MM-dd';

export function getLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

function shiftDateStr(date: string, days: number): string {
  return format(addDays(parseISO(date), days), DATE_FMT);
}

function composeDate(date: string, time: string): Date {
  return new Date(`${date}T${time}`);
}

function isValidDateInput(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = parseISO(date);
  return Number.isFinite(parsed.getTime()) && format(parsed, DATE_FMT) === date;
}

/** Reject clocks that JavaScript would silently move through a DST gap. */
function isValidLocalTime(date: string, time: string): boolean {
  if (!isValidDateInput(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return false;
  const parsed = composeDate(date, time);
  return (
    Number.isFinite(parsed.getTime()) &&
    format(parsed, DATE_FMT) === date &&
    format(parsed, 'HH:mm') === time
  );
}

function toStartPart(v: EventFormValues, tz: string): EventTimePart {
  if (v.allDay) return { date: v.startDate };
  return { dateTime: composeDate(v.startDate, v.startTime).toISOString(), timeZone: tz };
}

function toEndPart(v: EventFormValues, tz: string): EventTimePart {
  if (v.allDay) return { date: shiftDateStr(v.endDate, 1) }; // exclusive
  return { dateTime: composeDate(v.endDate, v.endTime).toISOString(), timeZone: tz };
}

export function parseAttendeeEmails(value: string): string[] {
  const emails = value
    .split(/[,;\n]+/)
    .map((email) => email.trim())
    .filter(Boolean);
  const unique = new Map<string, string>();
  for (const email of emails) {
    if (!z.string().email().safeParse(email).success)
      throw new Error(`Enter a valid guest email: ${email}`);
    unique.set(email.toLowerCase(), email);
  }
  return [...unique.values()];
}

/** Deltas preserve guests added elsewhere while this editor was open. */
export function buildAttendeeChanges(current: string, original: string) {
  const before = new Map(
    parseAttendeeEmails(original).map((email) => [email.toLowerCase(), email]),
  );
  const after = new Map(parseAttendeeEmails(current).map((email) => [email.toLowerCase(), email]));
  const add = [...after].filter(([email]) => !before.has(email)).map(([, email]) => email);
  const remove = [...before].filter(([email]) => !after.has(email)).map(([, email]) => email);
  if (add.length > 200 || remove.length > 200)
    throw new Error('Change up to 200 guest emails at a time');
  return add.length || remove.length ? { add, remove } : undefined;
}

export function validateForm(v: EventFormValues): string | null {
  if (!v.title.trim()) return 'Title is required';
  try {
    parseAttendeeEmails(v.attendeeEmails ?? '');
  } catch (error) {
    return error instanceof Error ? error.message : 'Enter valid guest emails';
  }
  if (!isValidDateInput(v.startDate) || !isValidDateInput(v.endDate)) {
    return 'Enter a valid start and end date';
  }
  if (v.allDay) {
    if (v.endDate < v.startDate) {
      return 'End date must be on or after the start date';
    }
    return null;
  }
  if (!isValidLocalTime(v.startDate, v.startTime) || !isValidLocalTime(v.endDate, v.endTime)) {
    return 'Enter valid times in your local time zone. Clock changes can make a time unavailable';
  }
  if (
    composeDate(v.endDate, v.endTime).getTime() <= composeDate(v.startDate, v.startTime).getTime()
  ) {
    return 'End must be after start';
  }
  return null;
}

export function buildCreatePayload(v: EventFormValues, calendarId = 'primary') {
  const error = validateForm(v);
  if (error) throw new Error(error);
  const tz = getLocalTimeZone();
  const emails = parseAttendeeEmails(v.attendeeEmails ?? '');
  if (emails.length > 200) throw new Error('Invite up to 200 guests at a time');
  return {
    calendarId,
    ...(emails.length ? { attendees: emails.map((email) => ({ email })) } : {}),
    summary: v.title.trim(),
    description: v.description.trim() || undefined,
    location: v.location.trim() || undefined,
    start: toStartPart(v, tz),
    end: toEndPart(v, tz),
  };
}

export function buildUpdatePatch(v: EventFormValues) {
  const error = validateForm(v);
  if (error) throw new Error(error);
  const tz = getLocalTimeZone();
  return {
    summary: v.title.trim(),
    description: v.description.trim(),
    location: v.location.trim(),
    start: toStartPart(v, tz),
    end: toEndPart(v, tz),
  };
}

export interface EventLike {
  title: string;
  description: string | null;
  location: string | null;
  startTime: string; // ISO datetime OR YYYY-MM-DD (all-day)
  endTime: string;
  allDay: boolean;
  attendees?: { email: string; organizer?: boolean }[];
}

export function eventToFormValues(e: EventLike): EventFormValues {
  const attendeeEmails = (e.attendees ?? [])
    .filter((attendee) => !attendee.organizer)
    .map((attendee) => attendee.email)
    .join(', ');
  if (e.allDay) {
    return {
      title: e.title === '(No title)' ? '' : e.title,
      allDay: true,
      startDate: e.startTime.slice(0, 10),
      startTime: '00:00',
      endDate: shiftDateStr(e.endTime.slice(0, 10), -1), // exclusive -> inclusive
      endTime: '00:00',
      location: e.location ?? '',
      description: e.description ?? '',
      attendeeEmails,
    };
  }
  const start = parseISO(e.startTime);
  const end = parseISO(e.endTime);
  return {
    title: e.title === '(No title)' ? '' : e.title,
    allDay: false,
    startDate: format(start, DATE_FMT),
    startTime: format(start, 'HH:mm'),
    endDate: format(end, DATE_FMT),
    endTime: format(end, 'HH:mm'),
    location: e.location ?? '',
    description: e.description ?? '',
    attendeeEmails,
  };
}

export function bumpEndAfterStart(v: EventFormValues): EventFormValues {
  if (!isValidDateInput(v.startDate) || !isValidDateInput(v.endDate)) return v;
  if (v.allDay) {
    if (v.endDate < v.startDate) {
      return { ...v, endDate: v.startDate };
    }
    return v;
  }
  if (!isValidLocalTime(v.startDate, v.startTime) || !isValidLocalTime(v.endDate, v.endTime))
    return v;
  const start = composeDate(v.startDate, v.startTime);
  const end = composeDate(v.endDate, v.endTime);
  if (end.getTime() <= start.getTime()) {
    const bumped = new Date(start.getTime() + 60 * 60 * 1000);
    return { ...v, endDate: format(bumped, DATE_FMT), endTime: format(bumped, 'HH:mm') };
  }
  return v;
}

export function emptyFormValues(prefill?: {
  start?: Date;
  end?: Date;
  allDay?: boolean;
}): EventFormValues {
  const start = prefill?.start ?? new Date();
  const end = prefill?.end ?? new Date(start.getTime() + 60 * 60 * 1000);
  return {
    title: '',
    allDay: prefill?.allDay ?? false,
    startDate: format(start, DATE_FMT),
    startTime: format(start, 'HH:mm'),
    endDate: format(end, DATE_FMT),
    endTime: format(end, 'HH:mm'),
    location: '',
    description: '',
    attendeeEmails: '',
  };
}
