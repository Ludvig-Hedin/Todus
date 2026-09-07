import { findAvailability, overlapsBusy, formatAvailability } from './calendar-availability';
import { describe, expect, it } from 'vitest';

const options = {
  timeMin: '2026-09-07T06:00:00Z',
  timeMax: '2026-09-07T16:00:00Z',
  timeZone: 'Europe/Stockholm',
  duration: 30,
  now: Date.parse('2026-09-07T06:00:00Z'),
};

describe('meeting availability', () => {
  it('uses local working hours and half-open busy intervals', () => {
    const busy = [{ start: '2026-09-07T07:00:00Z', end: '2026-09-07T08:00:00Z' }];
    const slots = findAvailability({ ...options, busy });
    expect(slots[0]).toEqual({
      start: '2026-09-07T08:00:00.000Z',
      end: '2026-09-07T08:30:00.000Z',
    });
    expect(slots.at(-1)?.end).toBe('2026-09-07T15:00:00.000Z');
    expect(overlapsBusy({ start: '2026-09-07T06:30:00Z', end: '2026-09-07T07:00:00Z' }, busy)).toBe(
      false,
    );
  });
  it('adjusts UTC times after Stockholm changes its clock and excludes weekends', () => {
    const slots = findAvailability({
      ...options,
      busy: [],
      timeMin: '2026-10-23T00:00:00Z',
      timeMax: '2026-10-27T00:00:00Z',
      now: 0,
    });
    expect(slots[0].start).toBe('2026-10-23T07:00:00.000Z');
    expect(slots.find((slot) => slot.start.startsWith('2026-10-26'))?.start).toBe(
      '2026-10-26T08:00:00.000Z',
    );
    expect(slots.some((slot) => /2026-10-2[45]/.test(slot.start))).toBe(false);
  });
  it('never includes past times or meetings crossing closing time', () => {
    const slots = findAvailability({
      ...options,
      duration: 60,
      busy: [],
      now: Date.parse('2026-09-07T14:01:00Z'),
    });
    expect(slots).toEqual([]);
  });
  it('prints an explicit date in the requested timezone', () => {
    expect(
      formatAvailability(
        { start: '2026-09-07T08:00:00Z', end: '2026-09-07T08:30:00Z' },
        'Europe/Stockholm',
      ),
    ).toBe('Mon, 7 Sept 2026, 10:00 to 10:30');
  });
});
