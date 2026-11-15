import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CUT_RANK } from '../src/actions';
import { decide, DEFAULT_FIREWALL, STAGES, type Approval, type StageIndex } from '../src/firewall';
import { INVENTORY_MIN_REFRESH_MS, needsEarlyRebuild, unknownScripts, withCurrentPolicy, type Inventory, type WorkerInfo } from '../src/inventory';
import type { Snapshot, Usage } from '../src/meters';
import { duplicateEntries, isGuard, LIMITS_BY_PRIORITY, policyCoverage, policyFor, registeredWorkers, UNCLASSIFIED_PRIORITY } from '../src/policy';
import { parseAttribution } from '../src/usage';

const STORAGE = '8pixel-status-storage';
const REVIEW = '8pixel-status-storage-review';
const GUARD = 'todus-budget-guard';

/** The account's Workers, read-only from the Cloudflare API. Refresh: scripts/check-policy.ts --write-fixture */
const account: { capturedAt: string; workers: string[] } = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/account-workers.json'), 'utf8'));

describe('policy coverage', () => {
  test('every Worker on the account has an explicit classification', () => {
    const c = policyCoverage(account.workers);
    expect(c.unclassified).toEqual([]);
    expect(c.stale).toEqual([]);
    expect(c.guards).toEqual([GUARD]);
  });

  test('the status store is an important app; its rehearsal copy is disposable', () => {
    expect(policyFor(STORAGE)).toEqual({ priority: 3, registered: true, classification: 'registered' });
    expect(policyFor(REVIEW)).toEqual({ priority: 1, registered: true, classification: 'registered' });
  });

  test('the status timer and the Runport mail relay are important apps', () => {
    expect(policyFor('8pixel-status-scheduler').priority).toBe(3);
    expect(policyFor('runport-mail').priority).toBe(3);
  });

  test('no Worker is in two tiers, and no tier lists the guard', () => {
    expect(duplicateEntries()).toEqual([]);
    expect(registeredWorkers().filter((w) => isGuard(w.name))).toEqual([]);
    for (const w of registeredWorkers()) expect(LIMITS_BY_PRIORITY[w.priority as 1 | 2 | 3]).toBeDefined();
  });

  test('an unknown Worker is explicit: cost-safe default priority, marked unclassified', () => {
    expect(UNCLASSIFIED_PRIORITY).toBe(1);
    expect(policyFor('brand-new-worker')).toEqual({ priority: 1, registered: false, classification: 'unclassified' });
    expect(policyCoverage([...account.workers, 'brand-new-worker']).unclassified).toEqual(['brand-new-worker']);
  });

  test('the guard and its test copy are never cut', () => {
    expect(policyFor(GUARD)).toEqual({ priority: 4, registered: true, classification: 'guard' });
    expect(policyFor('todus-budget-guard-test').priority).toBe(4);
  });
});

const info = (name: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => {
  const p = policyFor(name);
  return { name, priority: p.priority, registered: p.registered, kv: [], d1: [], r2: [], doNamespaces: [], queuesConsumed: [], workflows: [], ai: false, browser: false, vectorize: false, ...extra };
};
const AT = '2026-11-15T12:00:00.000Z';
/** The real account as an inventory, classified by the current policy. */
const accountInventory = (): Inventory => ({
  builtAt: AT,
  errors: [],
  workers: Object.fromEntries(account.workers.map((n) => [n, info(n, n.startsWith('8pixel-status-storage') ? { doNamespaces: [`ns-${n}`] } : {})])),
});

describe('a cached inventory follows the deployed policy', () => {
  test('Workers cached as unregistered priority 1 take their new priority at once', () => {
    const cached: Inventory = {
      builtAt: AT,
      errors: [],
      workers: { [STORAGE]: { ...info(STORAGE), priority: 1, registered: false }, gone: { ...info('gone'), priority: 3, registered: true } },
    };
    const inv = withCurrentPolicy(cached);
    expect(inv.workers[STORAGE]).toMatchObject({ priority: 3, registered: true });
    expect(inv.workers.gone).toMatchObject({ priority: 1, registered: false });
    expect(cached.workers[STORAGE].priority).toBe(1);
  });
});

describe('early inventory rebuild for Workers it has never seen', () => {
  const inv: Inventory = { builtAt: AT, errors: [], workers: { chess: info('chess') }, notScripts: ['pages-function'] };
  const plus = (ms: number) => new Date(Date.parse(AT) + ms);

  test('an active unknown Worker triggers a rebuild, at most hourly', () => {
    expect(unknownScripts(inv, ['chess', 'new-one', 'pages-function'])).toEqual(['new-one']);
    expect(needsEarlyRebuild(inv, ['new-one'], plus(INVENTORY_MIN_REFRESH_MS - 1))).toBe(false);
    expect(needsEarlyRebuild(inv, ['new-one'], plus(INVENTORY_MIN_REFRESH_MS))).toBe(true);
  });

  test('known Workers and names already proven not to be Workers never trigger one', () => {
    expect(needsEarlyRebuild(inv, ['chess', 'pages-function', ''], plus(10 * INVENTORY_MIN_REFRESH_MS))).toBe(false);
  });
});

describe('simulated budget breach on the real account (no live calls)', () => {
  const at = (minutes: number) => new Date(Date.parse(AT) + minutes * 60_000).toISOString();
  /** Workers requests that make the estimated total exactly `usd` (fixed $5 included). */
  const requestsFor = (usd: number) => 10_000_000 + (usd - 5) / 0.3e-6;
  const snap = (window: Usage, when: string): Snapshot => ({ at: when, window, day: {}, hour: {}, hourSpan: 1, aiNeuronsByDay: [], aiNeuronsToday: 0, aiNeuronsHour: 0 });
  const attr = () => parseAttribution({ wr: [], wm: [], wb: [], dor: [], dom: [], dpr: [], kvr: [], d1r: [], r2r: [], qr: [], wfr: [] });
  const atStage = (usd: number, approval: Approval | null = null) => {
    const inv = accountInventory();
    const first = decide(snap({ workers_requests: requestsFor(usd) }, at(0)), attr(), inv, DEFAULT_FIREWALL, {}, approval);
    return decide(snap({ workers_requests: requestsFor(usd) }, at(5)), attr(), inv, DEFAULT_FIREWALL, first.trackers, approval);
  };
  const level = (d: ReturnType<typeof decide>, w: string) => d.targets[w]?.level;
  const rank = (d: ReturnType<typeof decide>, w: string) => (level(d, w) ? CUT_RANK[level(d, w)!] : 0);

  test('stage by stage: the rehearsal copy goes first, the live store last, the guard never', () => {
    const rows = [10, 15, 18, 20, 22, 25].map((usd) => {
      const d = atStage(usd);
      return [STAGES[d.actingStage].name, level(d, REVIEW) ?? '-', level(d, STORAGE) ?? '-', level(d, GUARD) ?? '-'];
    });
    expect(rows).toEqual([
      ['warning', '-', '-', '-'],
      ['restrict', 'background', '-', '-'],
      ['stop-nonessential', 'ingress', '-', '-'],
      ['emergency', 'stub', 'background', '-'],
      ['comprehensive', 'stub', 'ingress', '-'],
      ['ceiling', 'stub', 'stub', '-'],
    ]);
  });

  test('at every stage, nothing disposable is cut less than anything important', () => {
    for (const usd of [15, 18, 20, 22, 25, 40]) {
      const d = atStage(usd);
      const byPriority = (p: number) => account.workers.filter((w) => policyFor(w).priority === p).map((w) => rank(d, w));
      expect(Math.min(...byPriority(1))).toBeGreaterThanOrEqual(Math.max(...byPriority(3)));
      expect(Math.min(...byPriority(2))).toBeGreaterThanOrEqual(Math.max(...byPriority(3)));
      expect(Object.keys(d.targets).filter(isGuard)).toEqual([]);
    }
  });

  test('cost protection still activates: at the $25 ceiling every Worker but the guard is fully stopped', () => {
    const d = atStage(25);
    expect(d.actingStage).toBe(6 as StageIndex);
    expect(Object.keys(d.targets).sort()).toEqual(account.workers.filter((w) => !isGuard(w)).sort());
    expect(new Set(Object.values(d.targets).map((t) => t.level))).toEqual(new Set(['stub']));
  });

  test('after an owner restore at a stage, that stage does not cut the status store again', () => {
    const start = '2026-10-24T00:00:00.000Z';
    const d = atStage(22, { at: at(-1), periodStart: start, approvedStage: 5 });
    expect(d.actingStage).toBe(0 as StageIndex);
    expect(d.targets).toEqual({});
  });
});
