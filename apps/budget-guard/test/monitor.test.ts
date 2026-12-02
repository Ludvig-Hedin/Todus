import { describe, expect, test } from 'bun:test';
import type { Snapshot } from '../src/meters';
import { assess, planAlerts, type AlertMemory } from '../src/monitor';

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
  test('quiet account is ok', () => {
    const a = assess(empty(), 'free');
    expect(a.level).toBe('ok');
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

  test('far over a daily allowance is critical, never more', () => {
    const s = empty();
    s.day.do_requests = 500_000;
    s.day.kv_writes = 5_000;
    s.day.workers_requests = 10_000_000;
    const a = assess(s, 'free');
    expect(a.level).toBe('critical');
  });

  test('daily allowances read today, not the trailing month', () => {
    const s = empty();
    s.window.kv_writes = 20_000;
    s.day.kv_writes = 10;
    expect(find(s, 'kv_writes').level).toBe('ok');
  });

  test('a fast rate raises a projection warning, never critical', () => {
    const s = empty();
    s.day.kv_writes = 100; // 10% so far
    s.hour.kv_writes = 200; // 100 an hour, 12 hours left
    const f = find(s, 'kv_writes');
    expect(f.projectedFraction).toBeCloseTo(1.3, 5);
    expect(f.level).toBe('warning');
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
  test('monthly included amounts are graded period-to-date', () => {
    const s = empty();
    s.window.workers_requests = 9_600_000;
    expect(find(s, 'workers_requests', 'paid').level).toBe('critical');
  });
});

describe('usage emails at 60, 70, 80, 90 and 100 percent', () => {
  const at = (h: number) => new Date(Date.parse(AT) + h * 3_600_000);
  const withKv = (n: number, when = AT) => {
    const s = empty(when);
    s.day.kv_writes = n;
    s.hour.kv_writes = 0;
    return assess(s, 'free');
  };
  const steps = (p: ReturnType<typeof planAlerts>) => p.raised.map((f) => f.step);

  test('under 60% is never emailed', () => {
    const quiet = planAlerts(withKv(535), {}, at(0));
    expect(quiet.raised).toEqual([]);
    expect(quiet.next).toEqual({});
  });

  test('each step is emailed once, in order, then nothing after 100%', () => {
    let memory: Record<string, AlertMemory> = {};
    const sent: number[] = [];
    const run = [600, 620, 700, 750, 800, 900, 950, 1000, 1200, 5000, 1000, 2000];
    run.forEach((n, i) => {
      const p = planAlerts(withKv(n), memory, at(i));
      sent.push(...steps(p));
      memory = p.next;
    });
    expect(sent).toEqual([0.6, 0.7, 0.8, 0.9, 1]);
  });

  test('a jump over several steps sends one email for the highest', () => {
    const p = planAlerts(withKv(930), {}, at(0));
    expect(steps(p)).toEqual([0.9]);
    expect(steps(planAlerts(withKv(950), p.next, at(1)))).toEqual([]);
  });

  test('the same step never repeats, however long it lasts', () => {
    const first = planAlerts(withKv(650), {}, at(0));
    const later = planAlerts(withKv(650), first.next, at(24 * 40));
    expect(later.raised).toEqual([]);
  });

  test('a dip and return does not re-send', () => {
    const first = planAlerts(withKv(720), {}, at(0));
    const dip = planAlerts(withKv(450), first.next, at(1));
    expect(dip.raised).toEqual([]);
    const back = planAlerts(withKv(720), dip.next, at(2));
    expect(back.raised).toEqual([]);
  });

  test('a fast rate alone never emails', () => {
    const s = empty();
    s.day.kv_writes = 100;
    s.hour.kv_writes = 200;
    expect(planAlerts(assess(s, 'free'), {}, at(0)).raised).toEqual([]);
  });

  test('daily reset at 00:00 UTC is silent and starts the steps over', () => {
    const late = planAlerts(withKv(1000, '2026-10-23T23:45:00.000Z'), {}, new Date('2026-10-23T23:45:00Z'));
    expect(steps(late)).toEqual([1]);
    const reset = planAlerts(withKv(5, '2026-10-24T00:15:00.000Z'), late.next, new Date('2026-10-24T00:15:00Z'));
    expect(reset.raised).toEqual([]);
    expect(reset.next.kv_writes).toBeUndefined();
    const again = planAlerts(withKv(610, '2026-10-24T12:00:00.000Z'), reset.next, new Date('2026-10-24T12:00:00Z'));
    expect(steps(again)).toEqual([0.6]);
  });

  test('state from before the steps does not re-send what was already sent', () => {
    const old: Record<string, AlertMemory> = { kv_writes: { notifiedLevel: 'warning', notifiedAt: AT } };
    expect(steps(planAlerts(withKv(760), old, at(1)))).toEqual([]);
    expect(steps(planAlerts(withKv(810), old, at(1)))).toEqual([0.8]);
    const crit: Record<string, AlertMemory> = { kv_writes: { notifiedLevel: 'critical', notifiedAt: AT } };
    expect(steps(planAlerts(withKv(950), crit, at(1)))).toEqual([]);
  });

  test('monthly usage rolling out of the window is forgotten silently', () => {
    const high = empty();
    high.window.r2_class_b = 8_000_000;
    const memory = planAlerts(assess(high, 'free'), {}, at(0)).next;
    expect(memory.r2_class_b.notifiedStep).toBe(0.8);
    const rolled = planAlerts(assess(empty(), 'free'), memory, at(24 * 31));
    expect(rolled.raised).toEqual([]);
    expect(rolled.next.r2_class_b).toBeUndefined();
  });
});
