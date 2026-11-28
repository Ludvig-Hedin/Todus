import { beforeEach, describe, expect, mock, test } from 'bun:test';

const sent: Array<{ raw: string }> = [];
mock.module('cloudflare:email', () => ({
  EmailMessage: class {
    constructor(
      readonly from: string,
      readonly to: string,
      readonly raw: string,
    ) {}
  },
}));

import { CloudflareApi } from '../src/actions';
import {
  APPROVAL_KEY,
  DEGRADED_ALERT_AFTER_MS,
  ENFORCEMENT_KEY,
  INVENTORY_KEY,
  LOCK_KEY,
  runCheck,
  SAVED_HISTORY_PREFIX,
  SAVED_KEY,
  STATE_KEY,
  type Env,
  type MonitorState,
} from '../src/index';
import { restoreAll } from '../src/restore';
import { fakeCloudflare, GAME, hourRow, MemoryKV, quietUsage, row, SERVER, type Mode } from './fake';

const NOW = new Date('2026-10-30T12:05:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const hourOf = (d: Date) => new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000).toISOString();
/** R2 Class A operations that make the estimated period total `usd` (fixed $5 included). */
const r2For = (usd: number) => 1_000_000 + (usd - 5) / 4.5e-6;

/** Usage worth `usd` this period, spent days ago, plus a quiet current hour (fresh analytics). */
function usage(usd = 5, extra: Record<string, unknown[]> = {}, at = () => NOW) {
  return () => {
    const u: Record<string, unknown> = quietUsage(hourOf(at()));
    if (usd > 5) u.r2 = [hourRow('2026-10-25T10:00:00Z', { requests: r2For(usd) }, { actionType: 'PutObject' })];
    return { ...u, ...extra };
  };
}

const ALERT = { send: async (m: any) => void sent.push(m) };
const makeEnv = (vars: Partial<Env> = {}, kv = new MemoryKV()): Env & { STATE: MemoryKV } =>
  ({ STATE: kv, CF_API_TOKEN: 't', ACCOUNT_ID: 'acc', PLAN: 'paid', ALERT, ALERT_FROM: 'g@x.com', ALERT_TO: 'o@x.com', ...vars }) as any;
const enforcing = (extra: Partial<Env> = {}) => makeEnv({ ENFORCEMENT: 'on', ...extra });
const noWait = { read: { sleep: async () => undefined, random: () => 0 } };
const run = (env: Env, f: typeof fetch, at = NOW) => runCheck(env, f, at, noWait);
const mutations = (calls: string[]) => calls.filter((c) => !c.startsWith('GET '));
const subjects = () => sent.map((m) => m.raw.match(/^Subject: (.*)$/m)?.[1] ?? '');
/** Two runs five minutes apart, the usual confirmation. */
async function confirmRuns(env: Env, f: typeof fetch) {
  await run(env, f, NOW);
  return run(env, f, later(5));
}

beforeEach(() => {
  sent.length = 0;
});

describe('monitoring', () => {
  test('normal usage: estimate is the fixed fee, nothing is changed', async () => {
    const cf = fakeCloudflare(usage());
    const state = await run(makeEnv(), cf.fetchFn);
    expect(state.status).toBe('ok');
    expect(state.lastReading?.totalUsd).toBe(5);
    expect(mutations(cf.calls)).toEqual([]);
    expect(sent).toEqual([]);
  });

  test('the inventory is built once and reused for a day', async () => {
    const cf = fakeCloudflare(usage());
    const env = makeEnv();
    await run(env, cf.fetchFn);
    const afterFirst = cf.calls.length;
    for (let i = 1; i < 10; i++) await run(env, cf.fetchFn, later(i * 5));
    expect(cf.calls.length).toBe(afterFirst);
    expect(JSON.parse(env.STATE.data.get(INVENTORY_KEY)!).workers[SERVER].d1).toEqual(['db-server']);
  });

  test('a quiet hour writes KV only for the heartbeat', async () => {
    const cf = fakeCloudflare(usage());
    const env = makeEnv();
    await run(env, cf.fetchFn);
    const writes = env.STATE.writes;
    for (let i = 1; i < 12; i++) await run(env, cf.fetchFn, later(i * 5));
    expect(env.STATE.writes - writes).toBe(1); // heartbeat at 30 minutes... and nothing else
  });

  test('$10 sends one warning with the estimate, and repeats nothing', async () => {
    const cf = fakeCloudflare(usage(10.5));
    const env = makeEnv();
    await confirmRuns(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(10));
    const warnings = subjects().filter((s) => s.includes('WARNING: about $10.50'));
    expect(warnings).toHaveLength(1);
    expect(mutations(cf.calls)).toEqual([]);
  });

  test('duplicate cron execution does not repeat alerts', async () => {
    const cf = fakeCloudflare(usage(10.5));
    const env = makeEnv();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn);
    expect(subjects().filter((s) => s.includes('WARNING'))).toHaveLength(1);
  });

  test('test alert is sent once per overrides value', async () => {
    const env = makeEnv();
    env.STATE.data.set('overrides', JSON.stringify({ testAlert: true, n: 1 }));
    const cf = fakeCloudflare(usage());
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(5));
    expect(subjects()).toEqual(['Budget guard test alert']);
  });

  test('a test deployment without a scope refuses to cut anything', async () => {
    const env = enforcing({ ALLOW_TEST_OVERRIDES: 'on' });
    const cf = fakeCloudflare(usage(25.5));
    await confirmRuns(env, cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
  });

  test('test-only overrides are ignored by the real guard', async () => {
    const env = enforcing();
    env.STATE.data.set('overrides', JSON.stringify({ forceUsd: 30 }));
    const cf = fakeCloudflare(usage());
    const state = await confirmRuns(env, cf.fetchFn);
    expect(state.lastReading?.totalUsd).toBe(5);
    expect(mutations(cf.calls)).toEqual([]);
  });
});

// The key property: no failure to read usage can ever cut anything.
describe('monitoring failures never cause a shutdown', () => {
  const failures: Array<[string, Record<string, unknown[] | unknown>, Mode]> = [
    ['HTTP 429', {}, { httpStatus: 429 }],
    ['HTTP 500', {}, { httpStatus: 500 }],
    ['network timeout', {}, { throws: true }],
    ['GraphQL error', {}, { graphqlError: 'Authentication error' }],
    ['malformed response', {}, { malformed: true }],
    ['missing dataset', { r2: undefined }, {}],
    ['missing attribution dataset', { wr: undefined }, {}],
    ['unexpected schema', { kv: 'not a list' }, {}],
    ['rows without numbers', { d1: [{ dimensions: { datetimeHour: '2026-10-30T12:00:00Z' } }] }, {}],
    ['negative number', { kv: [hourRow('2026-10-30T12:00:00Z', { requests: -5 }, { actionType: 'read' })] }, {}],
    ['stale analytics', { w: [hourRow('2026-10-27T10:00:00Z', { requests: 5 })] }, {}],
    ['incomplete analytics', { w: Array.from({ length: 1000 }, () => hourRow('2026-10-30T12:00:00Z', { requests: 1 })) }, {}],
  ];
  for (const [name, extra, mode] of failures) {
    test(`${name}: degraded, never a cut, even with the bill at $30 and the stub allowed`, async () => {
      const base = usage(30);
      const cf = fakeCloudflare(() => ({ ...base(), ...(extra as object) }), mode);
      const env = enforcing({ ENFORCEMENT_STUB: 'on' });
      for (let i = 0; i < 24; i++) expect((await run(env, cf.fetchFn, later(i * 5))).status).toBe('degraded');
      expect(mutations(cf.calls)).toEqual([]);
      expect(cf.world.domains).toHaveLength(2);
    });
  }

  test('transient errors retry within the run with exponential backoff and jitter', async () => {
    const cf = fakeCloudflare(usage(), { httpStatus: 503 });
    const waits: number[] = [];
    await runCheck(makeEnv(), cf.fetchFn, NOW, { read: { sleep: async (ms) => void waits.push(ms), random: () => 0.5 } });
    expect(cf.graphqlCalls()).toBe(9); // three queries, three attempts each
    expect(waits.sort((a, b) => a - b)).toEqual([1250, 1250, 1250, 3750, 3750, 3750]);
  });

  test('an outage: backoff between runs, one urgent email after 30 minutes, one recovery', async () => {
    const bad = fakeCloudflare(usage(30), { httpStatus: 500 });
    const env = enforcing();
    let reads = 0;
    for (let i = 0; i < 288; i++) {
      const before = bad.graphqlCalls();
      await run(env, bad.fetchFn, later(i * 5));
      if (bad.graphqlCalls() > before) reads++;
    }
    expect(reads).toBeLessThan(40);
    expect(subjects()).toEqual(['Budget guard URGENT: cannot read usage']);
    expect(mutations(bad.calls)).toEqual([]);
    const back = later(288 * 5 + 70);
    const state = await run(env, fakeCloudflare(usage(5, {}, () => back)).fetchFn, back);
    expect(state.status).toBe('ok');
    expect(subjects()).toContain('Budget guard: monitoring works again');
  });

  test('missed cron runs: the urgent email follows real elapsed time', async () => {
    const env = makeEnv();
    const bad = fakeCloudflare(usage(), { httpStatus: 500 });
    await run(env, bad.fetchFn, NOW);
    await run(env, bad.fetchFn, new Date(NOW.getTime() + DEGRADED_ALERT_AFTER_MS + 60_000));
    expect(subjects()).toEqual(['Budget guard URGENT: cannot read usage']);
  });

  test('the last valid reading is kept through failures', async () => {
    const env = makeEnv();
    await run(env, fakeCloudflare(usage()).fetchFn, NOW);
    const state = await run(env, fakeCloudflare(usage(), { httpStatus: 500 }).fetchFn, later(5));
    expect(state.lastReading?.at).toBe(NOW.toISOString());
  });

  test('corrupt monitoring state starts over and cuts nothing', async () => {
    const env = enforcing();
    env.STATE.data.set(STATE_KEY, '{not json');
    const cf = fakeCloudflare(usage(19));
    const state = await run(env, cf.fetchFn);
    expect(state.recoveredFromCorruptState).toBeDefined();
    expect(mutations(cf.calls)).toEqual([]); // a fresh state has no earlier reading to confirm with
  });

  test('a failed state read is never written back over the stored state', async () => {
    const env = makeEnv();
    env.STATE.data.set(STATE_KEY, JSON.stringify({ v: 3, status: 'ok', consecutiveFailures: 0, alerts: { x: 1 }, notices: {}, trackers: {} }));
    const realGet = env.STATE.get.bind(env.STATE);
    env.STATE.get = async (key: string) => {
      if (key === STATE_KEY) throw new Error('kv down');
      return realGet(key);
    };
    await run(env, fakeCloudflare(usage()).fetchFn);
    expect(JSON.parse(env.STATE.data.get(STATE_KEY)!).alerts).toEqual({ x: 1 });
  });

  test('corrupt overrides are ignored', async () => {
    const env = enforcing();
    env.STATE.data.set('overrides', 'garbage');
    const cf = fakeCloudflare(usage());
    await confirmRuns(env, cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
  });

  test('a missing inventory means no cut decisions at all', async () => {
    const cf = fakeCloudflare(usage(30), { failRest: (m, p) => p === '/accounts/acc/workers/scripts' });
    const env = enforcing();
    await confirmRuns(env, cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
  });
});

describe('enforcement', () => {
  test('off: the emergency email says what it would cut, nothing changes', async () => {
    const cf = fakeCloudflare(usage(20.5));
    await confirmRuns(makeEnv(), cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
    const email = sent.filter((m) => m.raw.includes('EMERGENCY')).at(-1)!.raw;
    expect(email).toContain('Enforcement is OFF. It would cut:');
    expect(email).toContain('chess (stub)');
    expect(email).toContain(`${SERVER} (background)`);
  });

  test('$15: the game loses its cron and queue, keeps its traffic; the server is untouched', async () => {
    const cf = fakeCloudflare(usage(15.5));
    await confirmRuns(enforcing(), cf.fetchFn);
    expect(cf.world.schedules[GAME]).toEqual([]);
    expect(cf.world.queues[1].settings.delivery_paused).toBe(true);
    expect(cf.world.domains.map((d) => d.hostname)).toContain('chess.ludvighedin.com');
    expect(cf.world.schedules[SERVER]).toHaveLength(1);
    expect(mutations(cf.calls).some((c) => c.includes(SERVER))).toBe(false);
  });

  test('$18: the game is off the internet, the owner hears before and after', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    await confirmRuns(env, cf.fetchFn);
    expect(cf.world.domains.map((d) => d.hostname)).toEqual(['api.todus.app']);
    expect(cf.world.subdomain[GAME]).toEqual({ enabled: false, previews_enabled: false });
    const s = subjects();
    expect(s.findIndex((x) => x.includes('WARNING'))).toBeLessThan(s.findIndex((x) => x.startsWith('Budget guard cut')));
    expect(sent.at(-1)!.raw).toContain('Restore record (backup copy):');
    expect(JSON.parse(env.STATE.data.get(ENFORCEMENT_KEY)!).cuts[GAME].level).toBe('ingress');
  });

  test('$22: the server loses its traffic too; the guard is never touched', async () => {
    const cf = fakeCloudflare(usage(22.5));
    await confirmRuns(enforcing(), cf.fetchFn);
    expect(cf.world.domains).toEqual([]);
    expect(cf.world.routes).toEqual([]);
    expect(cf.calls.some((c) => c.includes('todus-budget-guard') && !c.startsWith('GET'))).toBe(false);
  });

  test('$25 with the code swap approved: queues pause first, then the stub goes in', async () => {
    const cf = fakeCloudflare(usage(25.5));
    const env = enforcing({ ENFORCEMENT_STUB: 'on' });
    await confirmRuns(env, cf.fetchFn);
    expect(cf.world.queues.every((q) => q.settings.delivery_paused)).toBe(true);
    expect(cf.world.uploads.map((u) => u.split(':')[0]).sort()).toEqual([GAME, SERVER].sort());
    expect(cf.world.patches.every((p) => p === JSON.stringify({ settings: { delivery_paused: true } }))).toBe(true);
    expect(cf.world.deployed['todus-budget-guard'].stub).toBe(false);
    const saved = JSON.parse(env.STATE.data.get(SAVED_KEY)!);
    expect(saved.versions[SERVER]).toEqual([{ version_id: 'v-server', percentage: 100 }]);
    expect([...env.STATE.data.keys()].some((k) => k.startsWith(SAVED_HISTORY_PREFIX))).toBe(true);
  });

  test('$25 without the swap approved: traffic is cut, code stays', async () => {
    const cf = fakeCloudflare(usage(25.5));
    await confirmRuns(enforcing(), cf.fetchFn);
    expect(cf.world.uploads).toEqual([]);
    expect(cf.world.domains).toEqual([]);
  });

  test('extreme growth acts on the first reading', async () => {
    // 20M requests in the current hour: about $6 an hour.
    const cf = fakeCloudflare(usage(17, { wr: [{ sum: { requests: 20_000_000, cpuTimeUs: 0 }, dimensions: { scriptName: GAME } }] }));
    const base = cf.fetchFn;
    const env = enforcing();
    const f = fakeCloudflare(() => {
      const u: any = usage(17)();
      u.w.push(hourRow(hourOf(NOW), { requests: 20_000_000, cpuTimeUs: 0 }));
      u.wr = [{ sum: { requests: 20_000_000, cpuTimeUs: 0 }, dimensions: { scriptName: GAME } }];
      return u;
    });
    void base;
    await run(env, f.fetchFn);
    expect(f.world.domains.map((d) => d.hostname)).not.toContain('chess.ludvighedin.com');
  });

  test('no restore data, no cut', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    env.STATE.failPutKey = SAVED_KEY;
    await confirmRuns(env, cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
    expect(subjects()).toContain('Budget guard: cuts made, some failed');
  });

  test('concurrent runs: only one cuts', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    await run(env, cf.fetchFn);
    await Promise.all([run(env, cf.fetchFn, later(5)), run(env, cf.fetchFn, later(5))]);
    expect(cf.calls.filter((c) => c.startsWith('DELETE /accounts/acc/workers/domains')).length).toBe(1);
  });

  test('runs one minute apart confirm through KV after four minutes', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    for (let m = 0; m < 4; m++) await run(env, cf.fetchFn, later(m));
    expect(mutations(cf.calls)).toEqual([]);
    await run(env, cf.fetchFn, later(4));
    expect(cf.world.domains.map((d) => d.hostname)).toEqual(['api.todus.app']);
  });

  test('each run releases its lock, so the next run one minute later can escalate', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing({ ENFORCEMENT_STUB: 'on' });
    for (let m = 0; m <= 4; m++) await run(env, cf.fetchFn, later(m));
    expect(env.STATE.data.has(LOCK_KEY)).toBe(false);
    cf.world.uploads.length = 0;
    const high = fakeCloudflare(usage(25.5));
    Object.assign(high.world, cf.world);
    for (let m = 5; m <= 9; m++) await run(env, high.fetchFn, later(m));
    expect(high.world.uploads.map((u) => u.split(':')[0]).sort()).toEqual([GAME, SERVER].sort());
  });

  test('a held lock makes a run skip', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    await run(env, cf.fetchFn);
    env.STATE.data.set(LOCK_KEY, JSON.stringify({ runId: 'other', at: later(4).toISOString() }));
    await run(env, cf.fetchFn, later(5));
    expect(mutations(cf.calls)).toEqual([]);
  });

  test('a failed cut is reported, the rest still happens', async () => {
    const cf = fakeCloudflare(usage(18.5), { failRest: (m, p) => m === 'DELETE' && p.includes('/domains/') });
    const env = enforcing();
    await confirmRuns(env, cf.fetchFn);
    expect(cf.world.subdomain[GAME].enabled).toBe(false);
    expect(subjects()).toContain('Budget guard: cuts made, some failed');
  });

  test('an owner-approved restore is not undone at the same stage', async () => {
    const cf = fakeCloudflare(usage(18.5));
    const env = enforcing();
    env.STATE.data.set(APPROVAL_KEY, JSON.stringify({ at: NOW.toISOString(), periodStart: '2026-10-24T00:00:00.000Z', approvedStage: 3 }));
    await confirmRuns(env, cf.fetchFn);
    expect(mutations(cf.calls)).toEqual([]);
  });
});

describe('restore', () => {
  async function cutAll() {
    const cf = fakeCloudflare(usage(25.5));
    const env = enforcing({ ENFORCEMENT_STUB: 'on' });
    await confirmRuns(env, cf.fetchFn);
    return { cf, saved: JSON.parse(env.STATE.data.get(SAVED_KEY)!) };
  }

  test('restores code, traffic, crons and queues, and a rerun changes nothing', async () => {
    const { cf, saved } = await cutAll();
    const api = new CloudflareApi(cf.fetchFn, 't', 'acc', 1000);
    const result = await restoreAll(api, saved);
    expect(result.errors).toEqual([]);
    expect(cf.world.domains.map((d) => d.hostname).sort()).toEqual(['api.todus.app', 'chess.ludvighedin.com']);
    expect(cf.world.routes).toHaveLength(1);
    expect(cf.world.deployed[SERVER]).toEqual({ id: 'v-server', stub: false });
    expect(cf.world.queues.every((q) => !q.settings.delivery_paused)).toBe(true);
    expect(cf.world.schedules[GAME]).toEqual([{ cron: '*/30 * * * *' }]);
    const again = await restoreAll(api, saved);
    expect(again.errors).toEqual([]);
    expect(again.skipped).toContain(`code ${SERVER}`);
  });

  test('partial restore: only the chosen Workers come back', async () => {
    const { cf, saved } = await cutAll();
    await restoreAll(new CloudflareApi(cf.fetchFn, 't', 'acc', 1000), saved, [SERVER]);
    expect(cf.world.domains.map((d) => d.hostname)).toEqual(['api.todus.app']);
    expect(cf.world.deployed[GAME].stub).toBe(true);
  });

  test('code redeployed after the cut is kept', async () => {
    const { cf, saved } = await cutAll();
    cf.world.deployed[GAME] = { id: 'v-newer', stub: false };
    await restoreAll(new CloudflareApi(cf.fetchFn, 't', 'acc', 1000), saved);
    expect(cf.world.deployed[GAME].id).toBe('v-newer');
  });

  test('a failing step is reported and the others still run', async () => {
    const { cf, saved } = await cutAll();
    const broken = fakeCloudflare(usage(), { failRest: (m, p) => m === 'PUT' && p === '/accounts/acc/workers/domains' });
    Object.assign(broken.world, cf.world);
    const result = await restoreAll(new CloudflareApi(broken.fetchFn, 't', 'acc', 1000), saved);
    expect(result.errors.some((e) => e.includes('chess.ludvighedin.com'))).toBe(true);
    expect(broken.world.schedules[GAME]).toEqual([{ cron: '*/30 * * * *' }]);
  });

  test('missing backups: an empty record restores nothing and reports nothing broken', async () => {
    const cf = fakeCloudflare(usage());
    const result = await restoreAll(new CloudflareApi(cf.fetchFn, 't', 'acc', 1000), { domains: [], routes: [], subdomains: {}, schedules: {}, queues: {}, versions: {} });
    expect(result).toEqual({ restored: [], skipped: [], errors: [] });
  });
});

void (null as unknown as MonitorState);

describe('status Workers and unclassified Workers', () => {
  const STORAGE = '8pixel-status-storage';
  const REVIEW = '8pixel-status-storage-review';
  /** The fake account plus the 8pixel status store and its rehearsal copy, both SQLite Durable Objects. */
  function withStatus(usd: number) {
    const cf = fakeCloudflare(usage(usd));
    for (const name of [STORAGE, REVIEW]) {
      cf.world.scripts.push(name);
      cf.world.deployed[name] = { id: `v-${name}`, stub: false };
      cf.world.subdomain[name] = { enabled: true, previews_enabled: false };
      cf.world.namespaces.push({ id: `ns-${name}`, script: name, class: 'StatusData' });
    }
    return cf;
  }
  const touched = (calls: string[], name: string) => mutations(calls).filter((c) => c.includes(`/${name}/`) || c.endsWith(`/${name}`));

  test('$18: the rehearsal copy goes offline, the live status store keeps serving', async () => {
    const cf = withStatus(18.5);
    await confirmRuns(enforcing({ ENFORCEMENT_STUB: 'on' }), cf.fetchFn);
    expect(cf.world.subdomain[REVIEW]).toEqual({ enabled: false, previews_enabled: false });
    expect(cf.world.subdomain[STORAGE]).toEqual({ enabled: true, previews_enabled: false });
    expect(touched(cf.calls, STORAGE)).toEqual([]);
  });

  test('$20: the rehearsal copy is swapped out with its data class kept; the live store is untouched', async () => {
    const cf = withStatus(20.5);
    await confirmRuns(enforcing({ ENFORCEMENT_STUB: 'on' }), cf.fetchFn);
    const review = cf.world.uploads.find((u) => u.startsWith(`${REVIEW}:`));
    expect(review).toContain('export class StatusData extends DurableObject');
    expect(cf.world.uploads.some((u) => u.startsWith(`${STORAGE}:`))).toBe(false);
    expect(cf.world.subdomain[STORAGE].enabled).toBe(true);
    expect(touched(cf.calls, STORAGE)).toEqual([]);
  });

  test('$25: the live store stops last, keeps its data class, and the owner restore brings it back', async () => {
    const cf = withStatus(25.5);
    const env = enforcing({ ENFORCEMENT_STUB: 'on' });
    await confirmRuns(env, cf.fetchFn);
    expect(cf.world.uploads.find((u) => u.startsWith(`${STORAGE}:`))).toContain('export class StatusData extends DurableObject');
    expect(cf.world.deployed['todus-budget-guard'].stub).toBe(false);
    const saved = JSON.parse(env.STATE.data.get(SAVED_KEY)!);
    const result = await restoreAll(new CloudflareApi(cf.fetchFn, 't', 'acc', 1000), saved, [STORAGE]);
    expect(result.errors).toEqual([]);
    expect(cf.world.deployed[STORAGE]).toEqual({ id: `v-${STORAGE}`, stub: false });
    expect(cf.world.subdomain[STORAGE]).toEqual({ enabled: true, previews_enabled: false });
    expect(cf.world.deployed[REVIEW].stub).toBe(true);
  });

  test('a Worker deployed after the daily inventory is picked up within the hour and labelled in emails', async () => {
    let deployed = false;
    const cf = fakeCloudflare(() => ({
      ...usage(18.5)(),
      ...(deployed ? { wr: [row({ requests: 40, cpuTimeUs: 0 }, { scriptName: 'brand-new' })] } : {}),
    }));
    const env = enforcing();
    await confirmRuns(env, cf.fetchFn);
    const lists = () => cf.calls.filter((c) => c === 'GET /accounts/acc/workers/scripts').length;
    expect(lists()).toBe(1);

    cf.world.scripts.push('brand-new');
    cf.world.subdomain['brand-new'] = { enabled: true, previews_enabled: false };
    deployed = true;
    await run(env, cf.fetchFn, later(10));
    expect(lists()).toBe(1);
    expect(cf.world.subdomain['brand-new'].enabled).toBe(true);

    sent.length = 0;
    await run(env, cf.fetchFn, later(60));
    expect(lists()).toBe(2);
    expect(cf.world.subdomain['brand-new']).toEqual({ enabled: false, previews_enabled: false });
    expect(subjects()).not.toContain('Budget guard: Workers outside the shutdown policy');
    expect(sent.some((m) => m.raw.includes('cut on the default priority 1: brand-new'))).toBe(true);

    await run(env, cf.fetchFn, later(65));
    await run(env, cf.fetchFn, later(130));
    expect(lists()).toBe(2);
  });

  test('a script name that is not a Worker (e.g. Pages) never causes extra rebuilds', async () => {
    const cf = fakeCloudflare(() => ({ ...usage()(), wr: [row({ requests: 40, cpuTimeUs: 0 }, { scriptName: 'pages-thing' })] }));
    const env = makeEnv();
    await run(env, cf.fetchFn);
    const lists = () => cf.calls.filter((c) => c === 'GET /accounts/acc/workers/scripts').length;
    for (let i = 1; i <= 6; i++) await run(env, cf.fetchFn, later(i * 60));
    expect(lists()).toBe(1);
    expect(JSON.parse(env.STATE.data.get(INVENTORY_KEY)!).notScripts).toEqual(['pages-thing']);
  });

  test('a cached inventory from before a policy change is re-classified without a rebuild', async () => {
    const cf = withStatus(5);
    const env = makeEnv();
    await run(env, cf.fetchFn);
    const inv = JSON.parse(env.STATE.data.get(INVENTORY_KEY)!);
    inv.workers[STORAGE] = { ...inv.workers[STORAGE], priority: 1, registered: false };
    env.STATE.data.set(INVENTORY_KEY, JSON.stringify(inv));
    const calls = cf.calls.length;
    sent.length = 0;
    await run(env, cf.fetchFn, later(5));
    expect(cf.calls.length).toBe(calls);
    expect(subjects()).not.toContain('Budget guard: Workers outside the shutdown policy');
  });
});
