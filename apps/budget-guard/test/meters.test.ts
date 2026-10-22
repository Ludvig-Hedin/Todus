import { describe, expect, test } from 'bun:test';
import { decide, DEFAULT_CONFIG, kvMeter, METERS, overageUsd, r2Class, type Snapshot } from '../src/meters';

const empty = (): Snapshot => ({ window: {}, hour: {}, aiNeuronsByDay: [], aiNeuronsHour: 0 });

describe('decide', () => {
  test('idle account does not trip', () => {
    const d = decide(empty());
    expect(d.trip).toBe(false);
    expect(d.overageUsd).toBe(0);
  });

  test('every monthly usage meter trips at 80% of its allowance, before any charge', () => {
    for (const [key, spec] of Object.entries(METERS)) {
      if (spec.level || spec.derived) continue;
      const s = empty();
      s.window[key as keyof typeof METERS] = spec.included * 0.8;
      const d = decide(s);
      expect(d.trip, key).toBe(true);
      expect(d.overageUsd, key).toBe(0);
    }
  });

  test('79% of an allowance alone does not trip', () => {
    const s = empty();
    s.window.r2_class_a = 790_000;
    expect(decide(s).trip).toBe(false);
  });

  test('storage trips at 95% of the free amount, before any charge', () => {
    const s = empty();
    s.window.r2_storage_gb = 9.4;
    expect(decide(s).trip).toBe(false);
    s.window.r2_storage_gb = 9.5;
    const d = decide(s);
    expect(d.trip).toBe(true);
    expect(d.overageUsd).toBe(0);
  });

  test('burst in the recent hours trips even when the month is fine', () => {
    const s = empty();
    s.window.workers_requests = 150_000;
    s.hour.workers_requests = 100_000; // 1% of 10M
    const d = decide(s);
    expect(d.trip).toBe(true);
    expect(d.reasons.join()).toContain('one hour');
  });

  test('estimated log events have no burst rule of their own', () => {
    const s = empty();
    s.hour.workers_logs_events = 1_000_000;
    s.window.workers_logs_events = 1_000_000;
    expect(decide(s).trip).toBe(false);
  });

  test('storage levels have no burst rule', () => {
    const s = empty();
    s.hour.r2_storage_gb = 5;
    s.window.r2_storage_gb = 5;
    expect(decide(s).trip).toBe(false);
  });

  test('Workers AI overage is charged per day and trips at $0.50', () => {
    const s = empty();
    // 45,455 neurons over the free 10k on one day = $0.39, under the trip line.
    s.aiNeuronsByDay = [10_000 + 35_000];
    expect(decide(s).trip).toBe(false);
    s.aiNeuronsByDay = [10_000 + 46_000];
    expect(decide(s).trip).toBe(true);
    expect(overageUsd(s)).toBeCloseTo(0.506, 3);
  });

  test('Workers AI burst trips', () => {
    const s = empty();
    s.aiNeuronsHour = DEFAULT_CONFIG.aiHourlyNeuronLimit;
    expect(decide(s).trip).toBe(true);
  });

  test('unreadable numbers trip instead of being ignored', () => {
    const s = empty();
    s.window.kv_writes = Number.NaN;
    expect(decide(s).trip).toBe(true);
    const t = empty();
    t.aiNeuronsHour = Number.NaN;
    expect(decide(t).trip).toBe(true);
  });

  test('stricter config trips earlier', () => {
    const s = empty();
    s.window.workers_requests = 1_000;
    expect(decide(s, { ...DEFAULT_CONFIG, quotaTripFraction: 0.00001 }).trip).toBe(true);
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
