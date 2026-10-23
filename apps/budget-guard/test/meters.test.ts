import { describe, expect, test } from 'bun:test';
import { kvMeter, overageUsd, r2Class, type Snapshot } from '../src/meters';

const empty = (): Snapshot => ({ at: '2026-10-23T12:00:00Z', window: {}, day: {}, hour: {}, hourSpan: 1, aiNeuronsByDay: [], aiNeuronsToday: 0, aiNeuronsHour: 0 });

describe('overageUsd', () => {
  test('only counts meters allowed to bill', () => {
    const s = empty();
    s.window.workers_requests = 20_000_000; // $3 on Paid, nothing on Free
    s.window.r2_class_a = 2_000_000; // $4.50
    expect(overageUsd(s)).toBeCloseTo(7.5, 5);
    expect(overageUsd(s, (k) => k.startsWith('r2_'), false)).toBeCloseTo(4.5, 5);
  });
});

describe('operation classes', () => {
  test('unknown R2 operations count as the expensive class', () => {
    expect(r2Class('PutObject')).toBe('a');
    expect(r2Class('GetObject')).toBe('b');
    expect(r2Class('DeleteObject')).toBe('free');
    expect(r2Class('SomethingNew')).toBe('a');
  });

  test('unknown KV operations count as writes', () => {
    expect(kvMeter('read')).toBe('kv_reads');
    expect(kvMeter('list')).toBe('kv_lists');
    expect(kvMeter('delete')).toBe('kv_deletes');
    expect(kvMeter('write')).toBe('kv_writes');
    expect(kvMeter('mystery')).toBe('kv_writes');
  });
});
