import { describe, expect, test } from 'bun:test';
import { decide, DEFAULT_FIREWALL, ESCALATE_AFTER_MS, estimate, periodEnd, periodStart, stageFor, type Approval, type Trackers } from '../src/firewall';
import type { Inventory, WorkerInfo } from '../src/inventory';
import type { Snapshot, Usage } from '../src/meters';
import { parseAttribution, type Attribution } from '../src/usage';

const AT = '2026-10-30T12:00:00.000Z';
const cfg = DEFAULT_FIREWALL; // paid, $5 fixed, anchor 24
const snap = (window: Usage = {}, hour: Usage = {}, at = AT, extra: Partial<Snapshot> = {}): Snapshot => ({
  at, window, day: {}, hour, hourSpan: 1, aiNeuronsByDay: [], aiNeuronsToday: 0, aiNeuronsHour: 0, ...extra,
});
const emptyAttr = (): Attribution => parseAttribution({ wr: [], wm: [], wb: [], dor: [], dom: [], dpr: [], kvr: [], d1r: [], r2r: [], qr: [], wfr: [] });
const worker = (name: string, priority: 1 | 2 | 3 | 4, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  name, priority, registered: true, kv: [], d1: [], r2: [], doNamespaces: [], queuesConsumed: [], workflows: [], ai: false, browser: false, vectorize: false, ...extra,
});
const inv: Inventory = {
  builtAt: AT,
  errors: [],
  workers: Object.fromEntries(
    [
      worker('chess', 1, { d1: ['db-chess'] }),
      worker('ox', 1),
      worker('little-links', 2, { kv: ['kv-links'] }),
      worker('todus-server-v1-production', 3, { d1: ['db-server'], ai: true }),
      worker('weblab-publisher', 3),
      worker('todus-budget-guard', 4),
    ].map((w) => [w.name, w]),
  ),
};
/** Workers requests that make the estimated total exactly `usd` (fixed $5 included). */
const requestsFor = (usd: number) => 10_000_000 + (usd - 5) / 0.3e-6;
const at = (minutes: number) => new Date(Date.parse(AT) + minutes * 60_000).toISOString();

/** Two readings five minutes apart, as the cron would make them. */
function twoReadings(window: Usage, hour: Usage = {}, attr = emptyAttr(), approval: Approval | null = null) {
  const first = decide(snap(window, hour, at(0)), attr, inv, cfg, {}, approval);
  return decide(snap(window, hour, at(5)), attr, inv, cfg, first.trackers, approval);
}
const levels = (d: ReturnType<typeof decide>) => Object.fromEntries(Object.entries(d.targets).map(([w, t]) => [w, t.level]));

describe('billing period and estimate', () => {
  test('period runs from the 24th to the 24th', () => {
    expect(periodStart(new Date('2026-10-30T00:00:00Z'), 24).toISOString()).toBe('2026-10-24T00:00:00.000Z');
    expect(periodStart(new Date('2026-11-02T00:00:00Z'), 24).toISOString()).toBe('2026-10-24T00:00:00.000Z');
    expect(periodEnd(new Date('2026-10-24T00:00:00Z'), 24).toISOString()).toBe('2026-11-24T00:00:00.000Z');
    expect(periodStart(new Date('2027-03-01T00:00:00Z'), 31).toISOString()).toBe('2027-02-28T00:00:00.000Z');
  });

  test('normal usage costs only the fixed fee', () => {
    const e = estimate(snap({ workers_requests: 50_000, kv_reads: 1000 }), cfg);
    expect(e.totalUsd).toBe(5);
    expect(stageFor(e.totalUsd)).toBe(0);
  });

  test('stage thresholds', () => {
    expect([4.99, 10, 15, 18, 20, 22, 25, 1000].map(stageFor)).toEqual([0, 1, 2, 3, 4, 5, 6, 6]);
  });
});

describe('dollar stages', () => {
  test('$10 warns, cuts nothing', () => {
    const d = twoReadings({ workers_requests: requestsFor(10) });
    expect(d.stage).toBe(1);
    expect(d.targets).toEqual({});
  });

  test('$15 restricts background jobs of games and non-essential Workers', () => {
    expect(levels(twoReadings({ workers_requests: requestsFor(15) }))).toEqual({ chess: 'background', ox: 'background', 'little-links': 'background' });
  });

  test('$18 stops non-essential Workers', () => {
    expect(levels(twoReadings({ workers_requests: requestsFor(18) }))).toEqual({ chess: 'ingress', ox: 'ingress', 'little-links': 'ingress' });
  });

  test('$20 emergency: games fully off, important apps lose background jobs', () => {
    const l = levels(twoReadings({ workers_requests: requestsFor(20) }));
    expect(l).toMatchObject({ chess: 'stub', 'little-links': 'stub', 'todus-server-v1-production': 'background', 'weblab-publisher': 'background' });
  });

  test('$22 comprehensive shutdown cuts traffic to everything but the guard', () => {
    const l = levels(twoReadings({ workers_requests: requestsFor(22) }));
    expect(l['todus-server-v1-production']).toBe('ingress');
    expect(l['todus-budget-guard']).toBeUndefined();
  });

  test('$25 stops every controllable workload, the guard keeps running', () => {
    const l = levels(twoReadings({ workers_requests: requestsFor(25) }));
    expect(new Set(Object.values(l))).toEqual(new Set(['stub']));
    expect(Object.keys(l)).not.toContain('todus-budget-guard');
  });

  test('readings one minute apart confirm once the stage has lasted four minutes', () => {
    let t: Trackers = {};
    const acting: number[] = [];
    for (let m = 0; m <= 5; m++) {
      const d = decide(snap({ workers_requests: requestsFor(18) }, {}, at(m)), emptyAttr(), inv, cfg, t, null);
      acting.push(d.actingStage);
      t = d.trackers;
    }
    expect(acting).toEqual([0, 0, 0, 0, 3, 3]);
  });

  test('a dip below the stage restarts the confirmation clock', () => {
    let t = decide(snap({ workers_requests: requestsFor(18) }, {}, at(0)), emptyAttr(), inv, cfg, {}, null).trackers;
    t = decide(snap({ workers_requests: requestsFor(9) }, {}, at(3)), emptyAttr(), inv, cfg, t, null).trackers;
    const d = decide(snap({ workers_requests: requestsFor(18) }, {}, at(5)), emptyAttr(), inv, cfg, t, null);
    expect(d.actingStage).toBe(0);
  });

  test('a single reading does not act unless growth is extreme', () => {
    const d = decide(snap({ workers_requests: requestsFor(18) }), emptyAttr(), inv, cfg, {}, null);
    expect(d.targets).toEqual({});
    expect(d.pending.join()).toContain('second reading');
  });

  test('extreme growth acts on the first reading, at the stage reached within the hour', () => {
    // $3 an hour of requests: 10M requests an hour, with $16 already spent.
    const d = decide(snap({ workers_requests: requestsFor(16) }, { workers_requests: 10_000_000 }), emptyAttr(), inv, cfg, {}, null);
    expect(d.extreme).toBe(true);
    expect(d.velocityStage).toBe(3); // $19 within the hour
    expect(levels(d).chess).toBe('ingress');
  });

  test('projected to cross $20 within the hour triggers emergency even at $14 today, once confirmed', () => {
    const d = twoReadings({ workers_requests: requestsFor(14) }, { workers_requests: 21_000_000 });
    expect(d.velocityStage).toBe(4); // $20.30 within the hour
    expect(levels(d)['todus-server-v1-production']).toBe('background');
    expect(levels(d).chess).toBe('stub');
  });

  test('an owner-approved restore holds until a higher stage', () => {
    const approval: Approval = { at: at(-60), periodStart: '2026-10-24T00:00:00.000Z', approvedStage: 3 };
    expect(twoReadings({ workers_requests: requestsFor(18.5) }, {}, emptyAttr(), approval).targets).toEqual({});
    expect(Object.keys(twoReadings({ workers_requests: requestsFor(20.5) }, {}, emptyAttr(), approval).targets).length).toBeGreaterThan(0);
  });

  test('month rollover: a new period starts from the fixed fee and nothing restarts on its own', () => {
    const lastPeriod: Trackers = { last: { at: '2026-11-23T23:55:00.000Z', periodStart: '2026-10-24T00:00:00.000Z', stage: 6, velocityStage: 6, offenders: [] } };
    const d = decide(snap({ workers_requests: 1000 }, {}, '2026-11-24T00:05:00.000Z'), emptyAttr(), inv, cfg, lastPeriod, null);
    expect(d.estimate.periodStart).toBe('2026-11-24T00:00:00.000Z');
    expect(d.stage).toBe(0);
    expect(d.targets).toEqual({});
  });
});

describe('targeting the source', () => {
  const attrWith = (rows: Record<string, unknown[]>) => parseAttribution({ wr: [], wm: [], wb: [], dor: [], dom: [], dpr: [], kvr: [], d1r: [], r2r: [], qr: [], wfr: [], ...rows });

  test('a D1 write explosion in the server is cut at the server, games stay up', () => {
    // 52M rows written this period ($2 over the 50M included), 3M more per hour ($3/h).
    const attr = attrWith({ d1r: [{ sum: { rowsRead: 0, rowsWritten: 3_000_000 }, dimensions: { databaseId: 'db-server' } }] });
    const d = decide(snap({ d1_rows_written: 52_000_000 }, { d1_rows_written: 3_000_000 }), attr, inv, cfg, {}, null);
    expect(d.velocityStage).toBe(1); // $10 within the hour: a warning, no stage cuts
    expect(d.offenders.map((o) => o.worker)).toEqual(['todus-server-v1-production']);
    expect(d.offenders[0].extreme).toBe(true);
    expect(levels(d)['todus-server-v1-production']).toBe('ingress');
    expect(levels(d).chess).toBeUndefined();
  });

  test('a non-extreme offender waits for a second reading; over its included amount even priority 3 loses traffic', () => {
    const attr = attrWith({ d1r: [{ sum: { rowsRead: 0, rowsWritten: 100_000 }, dimensions: { databaseId: 'db-server' } }] });
    const first = decide(snap({ d1_rows_written: 52_500_000 }, { d1_rows_written: 100_000 }, at(0)), attr, inv, cfg, {}, null);
    expect(first.targets).toEqual({});
    const second = decide(snap({ d1_rows_written: 52_500_000 }, { d1_rows_written: 100_000 }, at(5)), attr, inv, cfg, first.trackers, null);
    expect(levels(second)).toEqual({ 'todus-server-v1-production': 'ingress' });
  });

  test('a targeted cut escalates only after two hours if the Worker still drives the cost', () => {
    const attr = attrWith({ d1r: [{ sum: { rowsRead: 0, rowsWritten: 100_000 }, dimensions: { databaseId: 'db-server' } }] });
    let t = decide(snap({ d1_rows_written: 52_500_000 }, { d1_rows_written: 100_000 }, at(0)), attr, inv, cfg, {}, null).trackers;
    t = decide(snap({ d1_rows_written: 52_500_000 }, { d1_rows_written: 100_000 }, at(5)), attr, inv, cfg, t, null).trackers;
    const soon = decide(snap({ d1_rows_written: 52_600_000 }, { d1_rows_written: 100_000 }, at(60)), attr, inv, cfg, t, null);
    expect(levels(soon)['todus-server-v1-production']).toBe('ingress');
    const later = decide(snap({ d1_rows_written: 52_700_000 }, { d1_rows_written: 100_000 }, at(5 + ESCALATE_AFTER_MS / 60_000)), attr, inv, cfg, soon.trackers, null);
    expect(levels(later)['todus-server-v1-production']).toBe('stub');
  });

  test('a KV write explosion is traced through the namespace binding', () => {
    const attr = attrWith({ kvr: [{ sum: { requests: 2_000_000 }, dimensions: { namespaceId: 'kv-links', actionType: 'write' } }] });
    const d = decide(snap({ kv_writes: 1_500_000 }, { kv_writes: 2_000_000 }), attr, inv, cfg, {}, null);
    expect(d.offenders[0].worker).toBe('little-links');
    expect(levels(d)['little-links']).toBe('ingress');
  });

  test('a Workers AI explosion is traced to the Worker bound to AI', () => {
    const d = decide(snap({}, {}, AT, { aiNeuronsByDay: [500_000], aiNeuronsHour: 200_000 }), emptyAttr(), inv, cfg, {}, null);
    expect(d.estimate.totalUsd).toBeGreaterThan(10);
    expect(d.offenders[0]).toMatchObject({ worker: 'todus-server-v1-production', service: 'ai', extreme: true });
  });

  test('a retry storm or endless loop shows up as an anomaly against the baseline', () => {
    const wb = Array.from({ length: 14 }, (_, i) => ({ sum: { requests: 2400 }, dimensions: { scriptName: 'ox', date: `2026-10-${String(15 + i).padStart(2, '0')}` } }));
    const attr = attrWith({ wb, wr: [{ sum: { requests: 2_000_000, cpuTimeUs: 0 }, dimensions: { scriptName: 'ox' } }] });
    const first = decide(snap({ workers_requests: 3_000_000 }, { workers_requests: 2_000_000 }, at(0)), attr, inv, cfg, {}, null);
    expect(first.anomalies.map((a) => a.worker)).toEqual(['ox']);
    const second = decide(snap({ workers_requests: 3_000_000 }, { workers_requests: 2_000_000 }, at(5)), attr, inv, cfg, first.trackers, null);
    expect(levels(second).ox).toBe('ingress');
  });

  test('a flood on an important app alone only pauses its background jobs, even after hours', () => {
    const wb = Array.from({ length: 14 }, (_, i) => ({ sum: { requests: 2400 }, dimensions: { scriptName: 'weblab-publisher', date: `2026-10-${String(15 + i).padStart(2, '0')}` } }));
    const attr = attrWith({ wb, wr: [{ sum: { requests: 2_000_000, cpuTimeUs: 0 }, dimensions: { scriptName: 'weblab-publisher' } }] });
    let t = decide(snap({ workers_requests: 3_000_000 }, { workers_requests: 2_000_000 }, at(0)), attr, inv, cfg, {}, null).trackers;
    let d = decide(snap({ workers_requests: 3_000_000 }, { workers_requests: 2_000_000 }, at(5)), attr, inv, cfg, t, null);
    expect(levels(d)['weblab-publisher']).toBe('background');
    d = decide(snap({ workers_requests: 3_000_000 }, { workers_requests: 2_000_000 }, at(300)), attr, inv, cfg, d.trackers, null);
    expect(levels(d)['weblab-publisher']).toBe('background');
  });

  test('a small spike (1 to 10 requests) is not an anomaly', () => {
    const attr = attrWith({ wr: [{ sum: { requests: 10, cpuTimeUs: 0 }, dimensions: { scriptName: 'ox' } }] });
    const d = decide(snap({ workers_requests: 100 }, { workers_requests: 10 }), attr, inv, cfg, {}, null);
    expect(d.anomalies).toEqual([]);
    expect(d.targets).toEqual({});
  });

  test('a restored Worker is exempt from targeted cuts for the approved window', () => {
    const attr = attrWith({ kvr: [{ sum: { requests: 2_000_000 }, dimensions: { namespaceId: 'kv-links', actionType: 'write' } }] });
    const approval: Approval = { at: at(-1), periodStart: '2026-10-24T00:00:00.000Z', approvedStage: 0, exemptUntil: { 'little-links': at(360) } };
    const d = decide(snap({ kv_writes: 1_500_000 }, { kv_writes: 2_000_000 }), attr, inv, cfg, {}, approval);
    // The $17.50-within-the-hour stage still applies; the targeted cut does not.
    expect(d.targets['little-links']?.reasons.some((r) => r.startsWith('offender'))).toBe(false);
  });

  test('a new, unregistered Worker is treated as priority 1', () => {
    const withNew: Inventory = { ...inv, workers: { ...inv.workers, 'new-thing': worker('new-thing', 1, { registered: false }) } };
    const first = decide(snap({ workers_requests: requestsFor(18) }, {}, at(0)), emptyAttr(), withNew, cfg, {}, null);
    const second = decide(snap({ workers_requests: requestsFor(18) }, {}, at(5)), emptyAttr(), withNew, cfg, first.trackers, null);
    expect(second.targets['new-thing'].level).toBe('ingress');
  });
});

describe('hard stop at 100% of an included amount', () => {
  const invR2: Inventory = {
    ...inv,
    workers: {
      ...inv.workers,
      'todus-server-v1-production': worker('todus-server-v1-production', 3, { d1: ['db-server'], ai: true, r2: ['mail'] }),
      ox: worker('ox', 1, { r2: ['ox-assets'] }),
      'todus-budget-guard': worker('todus-budget-guard', 4, { r2: ['guard'] }),
    },
  };
  const two = (window: Usage, attr = emptyAttr(), approval: Approval | null = null, inventory = invR2) => {
    const first = decide(snap(window, {}, at(0)), attr, inventory, cfg, {}, approval);
    return { first, second: decide(snap(window, {}, at(5)), attr, inventory, cfg, first.trackers, approval) };
  };

  test('under 100% nothing is cut', () => {
    const { second } = two({ r2_storage_gb: 9.9 });
    expect(second.usedUp).toEqual([]);
    expect(second.targets).toEqual({});
  });

  test('stored data at 100% cuts every Worker bound to it after a second reading, never the guard', () => {
    const { first, second } = two({ r2_storage_gb: 10.2 });
    expect(first.targets).toEqual({});
    expect(first.pending.length).toBeGreaterThan(0);
    expect(second.usedUp.map((u) => [u.label, u.workers])).toEqual([['R2 storage GB', ['ox', 'todus-server-v1-production']]]);
    expect(levels(second)).toEqual({ ox: 'ingress', 'todus-server-v1-production': 'ingress' });
    expect(second.targets['ox'].reasons[0]).toContain('included amount used up: R2 storage GB at 102.0%');
  });

  test('recent users of the service are cut, not every bound Worker', () => {
    const attr = parseAttribution({ wr: [], wm: [], wb: [], dor: [], dom: [], dpr: [], kvr: [], d1r: [], qr: [], wfr: [], r2r: [{ sum: { requests: 5000 }, dimensions: { bucketName: 'ox-assets', actionType: 'PutObject' } }] });
    const { second } = two({ r2_class_a: 1_000_001 }, attr);
    expect(second.usedUp[0].workers).toEqual(['ox']);
    expect(Object.keys(second.targets)).toEqual(['ox']);
  });

  test('a fast rate alone never causes a hard stop', () => {
    const first = decide(snap({ kv_writes: 100 }, { kv_writes: 900_000 }, at(0)), emptyAttr(), invR2, cfg, {}, null);
    expect(first.usedUp).toEqual([]);
  });

  test('a restore with exemption keeps the Worker running above 100%', () => {
    const approval: Approval = { at: at(-1), periodStart: '2026-10-24T00:00:00.000Z', approvedStage: 0, exemptUntil: { ox: at(600), 'todus-server-v1-production': at(600) } };
    const { second } = two({ r2_storage_gb: 10.2 }, emptyAttr(), approval);
    expect(second.targets).toEqual({});
  });
});
