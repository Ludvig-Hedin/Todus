import { describe, expect, test } from 'bun:test';
import type { Snapshot } from '../src/meters';
import { ALERT_COOLDOWN_MS, assess, planAlerts, type AlertMemory } from '../src/monitor';

const AT = '2026-10-23T12:00:00.000Z';
const empty = (at = AT): Snapshot => ({
  at,
  window: {},
  day: {},
  hour: {},
  hourSpan: 2,
  aiNeuronsByDay: [],
  aiNeuronsToday: 0,
  aiNeuronsHour: 0,
});
const find = (s: Snapshot, key: string, plan: 'free' | 'paid' = 'free') => assess(s, plan).findings.find((f) => f.key === key)!;

describe('assess on Workers Free', () => {
  test('quiet account is ok and never enforcement eligible', () => {
    const a = assess(empty(), 'free');
    expect(a.level).toBe('ok');
    expect(a.enforceReasons).toEqual([]);
  });

  test('daily allowances step through info, warning and critical', () => {
    const s = empty();
    s.day.kv_writes = 600;
    expect(find(s, 'kv_writes').level).toBe('info');
    s.day.kv_writes = 800;
    expect(find(s, 'kv_writes').level).toBe('warning');
    s.day.kv_writes = 920;
    expect(find(s, 'kv_writes').level).toBe('critical');
  });

  test('a daily allowance that cannot bill never makes enforcement eligible, even far over', () => {
    const s = empty();
    s.day.do_requests = 500_000;
    s.day.kv_writes = 5_000;
    s.day.workers_requests = 10_000_000;
    const a = assess(s, 'free');
    expect(a.level).toBe('critical');
    expect(a.enforceReasons).toEqual([]);
  });

  test('daily allowances read today, not the trailing month', () => {
    const s = empty();
    s.window.kv_writes = 20_000;
    s.day.kv_writes = 10;
    expect(find(s, 'kv_writes').level).toBe('ok');
  });

  test('R2 bills on Free, so 95% of a monthly amount is enforcement eligible', () => {
    const s = empty();
    s.window.r2_class_a = 940_000;
    expect(find(s, 'r2_class_a').level).toBe('critical');
    s.window.r2_class_a = 950_000;
    const a = assess(s, 'free');
    expect(find(s, 'r2_class_a').level).toBe('enforce');
    expect(a.enforceReasons.length).toBe(1);
  });

  test('a fast rate raises a projection warning, never critical or enforce', () => {
    const s = empty();
    s.day.kv_writes = 100; // 10% so far
    s.hour.kv_writes = 200; // 100 an hour, 12 hours left
    const f = find(s, 'kv_writes');
    expect(f.projectedFraction).toBeCloseTo(1.3, 5);
    expect(f.level).toBe('warning');
  });

  test('any estimated charge warns; $0.50 makes enforcement eligible', () => {
    const s = empty();
    s.window.r2_class_a = 1_010_000; // 10k over at $4.50 per million = $0.045
    expect(find(s, 'overage_usd').level).toBe('warning');
    s.window.r2_class_a = 1_200_000; // $0.90
    expect(find(s, 'overage_usd').level).toBe('enforce');
  });

  test('Workers AI does not bill on Free', () => {
    const s = empty();
    s.aiNeuronsByDay = [1_000_000];
    s.aiNeuronsToday = 1_000_000;
    const a = assess(s, 'free');
    expect(a.overageUsd).toBe(0);
    expect(a.enforceReasons).toEqual([]);
  });

  test('a bad number throws instead of reading as zero or as a breach', () => {
    const s = empty();
    s.day.kv_writes = Number.NaN;
    expect(() => assess(s, 'free')).toThrow();
    const t = empty();
    (t.window as any).r2_class_a = -1;
    expect(() => assess(t, 'free')).toThrow();
    expect(() => assess({ ...empty(), at: 'not a time' }, 'free')).toThrow();
  });
});

describe('assess on Workers Paid', () => {
  test('monthly meters bill and reach enforcement at 95%', () => {
    const s = empty();
    s.window.workers_requests = 9_600_000;
    expect(find(s, 'workers_requests', 'paid').level).toBe('enforce');
  });

  test('Workers AI overage counts per day', () => {
    const s = empty();
    s.aiNeuronsByDay = [10_000 + 46_000];
    expect(assess(s, 'paid').overageUsd).toBeCloseTo(0.506, 3);
  });
});

describe('alert deduplication', () => {
  const at = (h: number) => new Date(Date.parse(AT) + h * 3_600_000);
  const withKv = (n: number, when = AT) => {
    const s = empty(when);
    s.day.kv_writes = n;
    s.hour.kv_writes = 0;
    return assess(s, 'free');
  };

  test('first crossing alerts, the same level does not repeat within the cooldown', () => {
    const first = planAlerts(withKv(600), {}, at(0));
    expect(first.raised.map((f) => f.key)).toEqual(['kv_writes']);
    const again = planAlerts(withKv(650), first.next, at(1));
    expect(again.raised).toEqual([]);
  });

  test('an escalation alerts at once', () => {
    const first = planAlerts(withKv(600), {}, at(0));
    const up = planAlerts(withKv(920), first.next, at(0.25));
    expect(up.raised[0].level).toBe('critical');
  });

  test('the same level repeats after the cooldown', () => {
    const first = planAlerts(withKv(800), {}, at(0));
    const later = planAlerts(withKv(800), first.next, new Date(at(0).getTime() + ALERT_COOLDOWN_MS));
    expect(later.raised.length).toBe(1);
  });

  test('a dip to a lower level and back does not re-alert', () => {
    const first = planAlerts(withKv(920), {}, at(0));
    const dip = planAlerts(withKv(800), first.next, at(0.25));
    expect(dip.raised).toEqual([]);
    const back = planAlerts(withKv(920), dip.next, at(0.5));
    expect(back.raised).toEqual([]);
  });

  test('daily quota reset at 00:00 UTC sends one recovery', () => {
    const late = planAlerts(withKv(950, '2026-10-23T23:45:00.000Z'), {}, new Date('2026-10-23T23:45:00Z'));
    const reset = planAlerts(withKv(5, '2026-10-24T00:15:00.000Z'), late.next, new Date('2026-10-24T00:15:00Z'));
    expect(reset.recovered).toEqual(['KV writes per day']);
    expect(reset.next.kv_writes).toBeUndefined();
    const after = planAlerts(withKv(5, '2026-10-24T00:30:00.000Z'), reset.next, new Date('2026-10-24T00:30:00Z'));
    expect(after.recovered).toEqual([]);
  });

  test('monthly usage rolling out of the window sends one recovery', () => {
    const high = empty();
    high.window.r2_class_b = 8_000_000;
    const memory: Record<string, AlertMemory> = planAlerts(assess(high, 'free'), {}, at(0)).next;
    expect(memory.r2_class_b.notifiedLevel).toBe('warning');
    const rolled = planAlerts(assess(empty(), 'free'), memory, at(24 * 31));
    expect(rolled.recovered).toEqual(['R2 Class B operations']);
  });
});
