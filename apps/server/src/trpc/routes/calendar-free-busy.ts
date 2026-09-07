import { z } from 'zod';

const instant = z.string().datetime({ offset: true });
export const freeBusyInputSchema = z
  .object({
    timeMin: instant,
    timeMax: instant,
    accounts: z
      .array(
        z.object({
          connectionId: z.string().min(1),
          calendarIds: z.array(z.string().min(1)).min(1).max(50),
        }),
      )
      .min(1)
      .max(10),
  })
  .superRefine((value, ctx) => {
    const range = Date.parse(value.timeMax) - Date.parse(value.timeMin);
    if (range <= 0 || range > 15 * 86_400_000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Choose a range of up to 15 days.' });
    }
  });

const responseSchema = z.object({
  timeMin: instant,
  timeMax: instant,
  calendars: z.record(
    z.object({
      errors: z.array(z.unknown()).optional(),
      busy: z.array(z.object({ start: instant, end: instant })).optional(),
    }),
  ),
});

/** A missing or unreadable calendar must never be treated as free time. */
export function readFreeBusyResult(
  result: unknown,
  requested: string[],
  timeMin: string,
  timeMax: string,
): Array<{ start: string; end: string }> {
  const parsed = responseSchema.safeParse(result);
  if (
    !parsed.success ||
    Date.parse(parsed.data.timeMin) > Date.parse(timeMin) ||
    Date.parse(parsed.data.timeMax) < Date.parse(timeMax)
  ) {
    throw new Error('Google returned incomplete availability. Try again.');
  }
  return requested.flatMap((id) => {
    const calendar = Object.prototype.hasOwnProperty.call(parsed.data.calendars, id)
      ? parsed.data.calendars[id]
      : undefined;
    if (
      !calendar ||
      calendar.errors?.length ||
      !calendar.busy ||
      calendar.busy.some((range) => Date.parse(range.end) <= Date.parse(range.start))
    ) {
      throw new Error(
        'A selected calendar could not be checked. Reconnect it or change your selection.',
      );
    }
    return calendar.busy;
  });
}
