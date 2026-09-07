import { freeBusyInputSchema, readFreeBusyResult } from './calendar-free-busy';
import { describe, expect, it } from 'vitest';

const timeMin = '2026-09-07T06:00:00Z';
const timeMax = '2026-09-14T06:00:00Z';
const result = { timeMin, timeMax, calendars: { primary: { busy: [] } } };

describe('calendar free/busy boundary', () => {
  it('accepts an explicitly checked empty calendar', () => {
    expect(readFreeBusyResult(result, ['primary'], timeMin, timeMax)).toEqual([]);
  });
  it('refuses missing calendars, missing intervals, provider errors and partial ranges', () => {
    expect(() => readFreeBusyResult(result, ['secondary'], timeMin, timeMax)).toThrow();
    expect(() =>
      readFreeBusyResult({ ...result, calendars: { primary: {} } }, ['primary'], timeMin, timeMax),
    ).toThrow();
    expect(() =>
      readFreeBusyResult(
        { ...result, calendars: { primary: { busy: [], errors: [{}] } } },
        ['primary'],
        timeMin,
        timeMax,
      ),
    ).toThrow();
    expect(() =>
      readFreeBusyResult(
        { ...result, timeMax: '2026-09-08T06:00:00Z' },
        ['primary'],
        timeMin,
        timeMax,
      ),
    ).toThrow();
  });
  it('refuses invalid busy intervals', () => {
    expect(() =>
      readFreeBusyResult(
        { ...result, calendars: { primary: { busy: [{ start: timeMax, end: timeMin }] } } },
        ['primary'],
        timeMin,
        timeMax,
      ),
    ).toThrow();
  });
  it('rejects an empty selection, local timestamps and unbounded ranges', () => {
    const accounts = [{ connectionId: 'owned', calendarIds: ['primary'] }];
    expect(freeBusyInputSchema.safeParse({ accounts, timeMin, timeMax }).success).toBe(true);
    expect(freeBusyInputSchema.safeParse({ accounts: [], timeMin, timeMax }).success).toBe(false);
    expect(
      freeBusyInputSchema.safeParse({ accounts, timeMin: '2026-09-07T06:00:00', timeMax }).success,
    ).toBe(false);
    expect(
      freeBusyInputSchema.safeParse({ accounts, timeMin, timeMax: '2026-10-01T00:00:00Z' }).success,
    ).toBe(false);
  });
});
