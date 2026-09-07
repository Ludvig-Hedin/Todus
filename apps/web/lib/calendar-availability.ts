export type AvailabilitySlot = { start: string; end: string };

export function overlapsBusy(slot: AvailabilitySlot, busy: AvailabilitySlot[]): boolean {
  return busy.some(
    (range) =>
      Date.parse(slot.start) < Date.parse(range.end) &&
      Date.parse(slot.end) > Date.parse(range.start),
  );
}

/** Scan real instants so skipped and repeated local clock times cannot create false slots. */
export function findAvailability({
  timeMin,
  timeMax,
  timeZone,
  duration,
  busy,
  now = Date.now(),
}: {
  timeMin: string;
  timeMax: string;
  timeZone: string;
  duration: number;
  busy: AvailabilitySlot[];
  now?: number;
}): AvailabilitySlot[] {
  if (![15, 30, 45, 60].includes(duration)) return [];
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = (time: number) =>
    Object.fromEntries(formatter.formatToParts(time).map((p) => [p.type, p.value]));
  const step = 15 * 60_000;
  const results: AvailabilitySlot[] = [];
  const maximum = Date.parse(timeMax);
  for (
    let start = Math.ceil(Math.max(Date.parse(timeMin), now) / step) * step;
    start + duration * 60_000 <= maximum;
    start += step
  ) {
    const end = start + duration * 60_000;
    const from = parts(start);
    const to = parts(end);
    const startMinute = Number(from.hour) * 60 + Number(from.minute);
    const endMinute = Number(to.hour) * 60 + Number(to.minute);
    if (
      ['Sat', 'Sun'].includes(from.weekday) ||
      startMinute < 9 * 60 ||
      endMinute > 17 * 60 ||
      from.year !== to.year ||
      from.month !== to.month ||
      from.day !== to.day ||
      endMinute - startMinute !== duration
    )
      continue;
    const slot = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
    if (!overlapsBusy(slot, busy)) results.push(slot);
  }
  return results;
}

export function formatAvailability(slot: AvailabilitySlot, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(slot.start));
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return `${day}, ${time.format(new Date(slot.start))} to ${time.format(new Date(slot.end))}`;
}
