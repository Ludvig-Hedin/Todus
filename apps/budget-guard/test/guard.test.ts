import { beforeEach, describe, expect, mock, test } from 'bun:test';

// The Workers email module does not exist under bun; capture messages instead.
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
import { DEGRADED_ALERT_AFTER_MS, LOCK_KEY, runCheck, SAVED_KEY, STATE_KEY, type Env, type MonitorState } from '../src/index';
import { restoreAll } from '../src/restore';
import { parseSums } from '../src/usage';

class MemoryKV {
  data = new Map<string, string>();
  failGet = false;
  failPut = false;
  failPutKey?: string;
  reads = 0;
  writes = 0;
  async get(key: string) {
    this.reads++;
    if (this.failGet) throw new Error('kv down');
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string) {
    if (this.failPut || key === this.failPutKey) throw new Error('kv down');
    this.writes++;
    this.data.set(key, value);
  }
}

const NOW = new Date('2026-10-23T12:05:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const hourRow = (iso: string, sum: Record<string, number>, extra: Record<string, string> = {}) => ({ sum, dimensions: { datetimeHour: iso, ...extra } });

// One recent invocation, like the guard's own cron run, so analytics look fresh.
const quiet = () => ({
  w: [hourRow('2026-10-23T12:00:00Z', { requests: 4, cpuTimeUs: 0 })],
  pf: [], doi: [], dop: [], kv: [], r2: [], q: [], vq: [], d1: [], wf: [], br: [], ct: [], ai: [],
  r2s: [], kvs: [], dos: [], dosql: [], vs: [], d1s: [],
});
/** R2 Class A at 96% of the monthly free amount: the one thing that can bill on Free. */
const r2Burn = () => ({ r2: [hourRow('2026-10-23T11:00:00Z', { requests: 960_000 }, { actionType: 'PutObject' })] });

type Mode = { graphqlError?: string; httpStatus?: number; throws?: boolean; malformed?: boolean; failRest?: (method: string, path: string) => boolean };

/** Fake Cloudflare with one protected Worker (the server) and one game. */
function fakeCloudflare(usage: Record<string, unknown> = {}, mode: Mode = {}) {
  const calls: string[] = [];
  let graphqlCalls = 0;
  const world = {
    domains: [
      { id: 'd1', hostname: 'api.todus.app', service: 'todus-server-v1-production', zone_id: 'z1', environment: 'production' },
      { id: 'd2', hostname: 'chess.ludvighedin.com', service: 'chess', zone_id: 'z2', environment: 'production' },
    ],
    routes: [{ id: 'r1', pattern: 'todus.app/*', script: 'todus-server-v1-production' }],
    subdomain: { 'todus-server-v1-production': { enabled: true, previews_enabled: true }, chess: { enabled: true, previews_enabled: false } } as Record<string, any>,
    schedules: { 'todus-server-v1-production': [{ cron: '0 * * * *' }], chess: [{ cron: '*/30 * * * *' }] } as Record<string, any[]>,
    queues: [
      { queue_id: 'q1', queue_name: 'thread-queue-prod', settings: { delivery_paused: false }, consumers: [{ script: 'todus-server-v1-production' }] },
      { queue_id: 'q2', queue_name: 'chess-moves', settings: { delivery_paused: false }, consumers: [{ script: 'chess' }] },
    ],
    deployed: { 'todus-server-v1-production': { id: 'v-server', stub: false }, chess: { id: 'v-chess', stub: false } } as Record<string, { id: string; stub: boolean }>,
    uploads: [] as string[],
  };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result, result_info: { total_pages: 1 } }), { status: 200 });
  const fetchFn = async function (this: unknown, url: string, init?: RequestInit) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    const method = init?.method ?? 'GET';
    const path = String(url).replace('https://api.cloudflare.com/client/v4', '').replace(/[?&]page=.*$/, '');
    if (path === '/graphql') {
      graphqlCalls++;
      if (mode.throws) throw new Error('The operation timed out');
      if (mode.httpStatus) return new Response('nope', { status: mode.httpStatus });
      if (mode.malformed) return new Response('<html>oops</html>', { status: 200 });
      if (mode.graphqlError) return new Response(JSON.stringify({ errors: [{ message: mode.graphqlError }] }));
      return new Response(JSON.stringify({ data: { viewer: { accounts: [{ ...quiet(), ...usage }] } } }));
    }
    calls.push(`${method} ${path}`);
    if (mode.failRest?.(method, path)) return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: 'boom' }] }), { status: 500 });
    let m: RegExpMatchArray | null;
    if (path === '/accounts/acc/workers/domains' && method === 'GET') return ok(world.domains);
    if (path === '/accounts/acc/workers/domains' && method === 'PUT') {
      const d = JSON.parse(String(init?.body));
      world.domains.push({ id: `d-${d.hostname}`, ...d });
      return ok(d);
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/domains\/(.+)$/)) && method === 'DELETE') {
      world.domains = world.domains.filter((d) => d.id !== m![1]);
      return ok(null);
    }
    if (path === '/zones?account.id=acc') return ok([{ id: 'z1', name: 'todus.app' }]);
    if (path === '/zones/z1/workers/routes' && method === 'GET') return ok(world.routes);
    if (path === '/zones/z1/workers/routes' && method === 'POST') {
      world.routes.push({ id: 'r-new', ...JSON.parse(String(init?.body)) });
      return ok({});
    }
    if ((m = path.match(/^\/zones\/z1\/workers\/routes\/(.+)$/)) && method === 'DELETE') {
      world.routes = world.routes.filter((r) => r.id !== m![1]);
      return ok(null);
    }
    if (path === '/accounts/acc/workers/scripts' && method === 'GET') {
      return ok([{ id: 'todus-server-v1-production' }, { id: 'chess' }, { id: 'todus-budget-guard' }]);
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/subdomain$/))) {
      if (method === 'POST') world.subdomain[m[1]] = JSON.parse(String(init?.body));
      return ok(world.subdomain[m[1]] ?? { enabled: false, previews_enabled: false });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/schedules$/))) {
      if (method === 'PUT') world.schedules[m[1]] = JSON.parse(String(init?.body));
      return ok({ schedules: world.schedules[m[1]] ?? [] });
    }
    if (path === '/accounts/acc/workers/durable_objects/namespaces') return ok([{ script: 'chess', class: 'Room' }]);
    if (path === '/accounts/acc/workflows') return ok([]);
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/deployments$/))) {
      if (method === 'POST') {
        world.deployed[m[1]] = { id: JSON.parse(String(init?.body)).versions[0].version_id, stub: false };
        return ok({});
      }
      return ok({ deployments: [{ versions: [{ version_id: world.deployed[m[1]].id, percentage: 100 }] }] });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/settings$/))) return ok({ bindings: [] });
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/versions\/(.+)$/))) {
      return ok({ annotations: world.deployed[m[1]]?.stub ? { 'workers/tag': 'budget-guard-stub' } : {} });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)$/)) && method === 'PUT') {
      const form = init?.body as FormData;
      world.uploads.push(`${m[1]}:${await (form.get('stub.mjs') as Blob).text()}`);
      world.deployed[m[1]] = { id: `v-stub-${m[1]}`, stub: true };
      return ok({});
    }
    if (path === '/accounts/acc/queues' && method === 'GET') return ok(world.queues);
    if ((m = path.match(/^\/accounts\/acc\/queues\/(.+)$/))) {
      const q = world.queues.find((x) => x.queue_id === m![1])!;
      if (method === 'PATCH') q.settings = JSON.parse(String(init?.body)).settings;
      return ok(q);
    }
    return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: `unexpected ${method} ${path}` }] }), { status: 404 });
  } as unknown as typeof fetch;
  return { fetchFn, calls, world, graphqlCalls: () => graphqlCalls };
}

const ALERT = { send: async (m: any) => void sent.push(m) };
const makeEnv = (vars: Partial<Env> = {}, kv = new MemoryKV()): Env & { STATE: MemoryKV } =>
  ({ STATE: kv, CF_API_TOKEN: 't', ACCOUNT_ID: 'acc', ALERT, ALERT_FROM: 'g@x.com', ALERT_TO: 'o@x.com', ...vars }) as any;
const enforcing = (allowlist = 'chess', extra: Partial<Env> = {}) => makeEnv({ ENFORCEMENT: 'on', ENFORCEMENT_ALLOWLIST: allowlist, ...extra });
const noWait = { read: { sleep: async () => undefined, random: () => 0 } };
const run = (env: Env, f: typeof fetch, at = NOW) => runCheck(env, f, at, noWait);
const mutations = (calls: string[]) => calls.filter((c) => !c.startsWith('GET '));
const subjects = () => sent.map((m) => m.raw.match(/^Subject: (.*)$/m)?.[1]);

beforeEach(() => {
  sent.length = 0;
});

describe('monitoring', () => {
  test('normal usage: ok, no REST calls, nothing changed', async () => {
    const cf = fakeCloudflare();
    const state = await run(makeEnv(), cf.fetchFn);
    expect(state.status).toBe('ok');
    expect(cf.calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  test('approaching a limit sends one alert and repeats nothing on the next run', async () => {
    const cf = fakeCloudflare({ kv: [hourRow('2026-10-23T09:00:00Z', { requests: 800 }, { actionType: 'write' })] });
    const env = makeEnv();
    await run(env, cf.fetchFn);
    expect(subjects()).toEqual(['Budget guard WARNING: KV writes per day at 80.0%']);
    await run(env, cf.fetchFn, later(15));
    expect(sent.length).toBe(1);
  });

  test('duplicate cron execution does not send the alert twice', async () => {
    const cf = fakeCloudflare({ kv: [hourRow('2026-10-23T09:00:00Z', { requests: 800 }, { actionType: 'write' })] });
    const env = makeEnv();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn);
    expect(sent.length).toBe(1);
  });

  test('a quiet day writes KV at most once an hour', async () => {
    const cf = fakeCloudflare();
    const env = makeEnv();
    for (let i = 0; i < 8; i++) await run(env, cf.fetchFn, later(i * 15));
    expect(env.STATE.writes).toBe(2); // first run and the hourly heartbeat
    expect(env.STATE.reads).toBe(16); // state and overrides per run
  });

  test('test alert is sent once per overrides value', async () => {
    const env = makeEnv();
    env.STATE.data.set('overrides', JSON.stringify({ testAlert: true, n: 1 }));
    await run(env, fakeCloudflare().fetchFn);
    await run(env, fakeCloudflare().fetchFn, later(15));
    expect(subjects()).toEqual(['Budget guard test alert']);
  });

  test('parseSums splits today, the recent hours and the month', () => {
    const s = parseSums(
      {
        ...quiet(),
        w: [
          hourRow('2026-10-01T10:00:00Z', { requests: 1000, cpuTimeUs: 0 }),
          hourRow('2026-10-23T01:00:00Z', { requests: 10, cpuTimeUs: 0 }),
          hourRow('2026-10-23T12:00:00Z', { requests: 5, cpuTimeUs: 0 }),
        ],
      },
      NOW,
    );
    expect(s.window.workers_requests).toBe(1015);
    expect(s.day.workers_requests).toBe(15);
    expect(s.recent.workers_requests).toBe(5);
    expect(s.recentHours).toBeCloseTo(1 + 5 / 60, 5);
  });
});

// The most important property: no failure to read usage can ever switch anything off.
describe('monitoring failures never cause a shutdown', () => {
  const failures: Array<[string, Record<string, unknown>, Mode]> = [
    ['HTTP 429', {}, { httpStatus: 429 }],
    ['HTTP 500', {}, { httpStatus: 500 }],
    ['network timeout', {}, { throws: true }],
    ['GraphQL error', {}, { graphqlError: 'Authentication error' }],
    ['rate limit message', {}, { graphqlError: 'Rate limiter budget depleted. Please try again after 5 minutes.' }],
    ['malformed response', {}, { malformed: true }],
    ['missing dataset', { r2: undefined }, {}],
    ['unexpected schema', { kv: 'not a list' }, {}],
    ['bad number', { kv: [hourRow('2026-10-23T12:00:00Z', { requests: -5 }, { actionType: 'read' })] }, {}],
    ['stale analytics', { w: [hourRow('2026-10-20T10:00:00Z', { requests: 5 })] }, {}],
    ['incomplete analytics (full page)', { w: Array.from({ length: 1000 }, () => hourRow('2026-10-23T12:00:00Z', { requests: 1 })) }, {}],
  ];
  for (const [name, usage, mode] of failures) {
    test(`${name}: degraded, enforcement never runs`, async () => {
      const cf = fakeCloudflare({ ...r2Burn(), ...usage }, mode);
      const env = enforcing('chess', { ENFORCEMENT_STUB: 'on' });
      env.STATE.data.set('overrides', JSON.stringify({ forceTrip: true }));
      for (let i = 0; i < 12; i++) {
        const state = await run(env, cf.fetchFn, later(i * 15));
        expect(state.status).toBe('degraded');
      }
      expect(cf.calls).toEqual([]);
      expect(cf.world.domains).toHaveLength(2);
    });
  }

  test('transient errors are retried inside a run with backoff', async () => {
    const cf = fakeCloudflare({}, { httpStatus: 503 });
    const waits: number[] = [];
    await runCheck(makeEnv(), cf.fetchFn, NOW, { read: { sleep: async (ms) => void waits.push(ms), random: () => 0.5 } });
    expect(cf.graphqlCalls()).toBe(6); // two queries, three attempts each
    expect(waits).toEqual([1250, 1250, 3750, 3750]);
  });

  test('non-transient errors are not retried', async () => {
    const cf = fakeCloudflare({}, { graphqlError: 'Authentication error' });
    await run(makeEnv(), cf.fetchFn);
    expect(cf.graphqlCalls()).toBe(2);
  });

  test('a day-long outage: backoff, one warning after an hour, one recovery, nothing cut', async () => {
    const bad = fakeCloudflare(r2Burn(), { httpStatus: 500 });
    const env = enforcing();
    let reads = 0;
    for (let i = 0; i < 96; i++) {
      const before = bad.graphqlCalls();
      await run(env, bad.fetchFn, later(i * 15));
      if (bad.graphqlCalls() > before) reads++;
    }
    expect(reads).toBeLessThan(20); // backoff skips most runs
    expect(subjects()).toEqual(['Budget guard: cannot read usage']);
    expect(bad.calls).toEqual([]);
    const back = later(96 * 15 + 200);
    const hour = new Date(Math.floor(back.getTime() / 3_600_000) * 3_600_000).toISOString();
    const good = fakeCloudflare({ w: [hourRow(hour, { requests: 4, cpuTimeUs: 0 })] });
    const state = await run(env, good.fetchFn, back);
    expect(state.status).toBe('ok');
    expect(subjects()).toContain('Budget guard: monitoring works again');
  });

  test('missed cron runs: the degraded warning follows real elapsed time, not run counts', async () => {
    const env = makeEnv();
    const bad = fakeCloudflare({}, { httpStatus: 500 });
    await run(env, bad.fetchFn, NOW);
    // The next run happens late, after a long gap with no runs at all.
    await run(env, bad.fetchFn, new Date(NOW.getTime() + DEGRADED_ALERT_AFTER_MS + 60_000));
    expect(subjects()).toEqual(['Budget guard: cannot read usage']);
  });

  test('the last valid snapshot is kept through failures', async () => {
    const env = makeEnv();
    await run(env, fakeCloudflare().fetchFn, NOW);
    const state = await run(env, fakeCloudflare({}, { httpStatus: 500 }).fetchFn, later(15));
    expect(state.lastSnapshot?.at).toBe(NOW.toISOString());
    const stored: MonitorState = JSON.parse(env.STATE.data.get(STATE_KEY)!);
    expect(stored.lastSnapshot?.at).toBe(NOW.toISOString());
  });

  test('corrupt stored state starts over without any action', async () => {
    const env = enforcing();
    env.STATE.data.set(STATE_KEY, '{not json');
    const cf = fakeCloudflare();
    const state = await run(env, cf.fetchFn);
    expect(state.recoveredFromCorruptState).toBeDefined();
    expect(cf.calls).toEqual([]);
  });

  test('corrupt overrides are ignored, never read as a trip', async () => {
    const env = enforcing();
    env.STATE.data.set('overrides', 'garbage');
    const cf = fakeCloudflare();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(cf.calls).toEqual([]);
  });

  test('broken KV still monitors and never cuts', async () => {
    const kv = new MemoryKV();
    kv.failGet = true;
    kv.failPut = true;
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    env.STATE = kv as any;
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(mutations(cf.calls)).toEqual([]);
  });
});

describe('enforcement', () => {
  test('off by default: a real billable breach alerts but changes nothing', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = makeEnv();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(cf.calls).toEqual([]);
    expect(subjects()[0]).toContain('CRITICAL: R2 Class A operations');
  });

  test('a daily free quota far over never enforces, even with enforcement on', async () => {
    const cf = fakeCloudflare({ doi: [hourRow('2026-10-23T11:00:00Z', { requests: 500_000 })] });
    const env = enforcing();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(cf.calls).toEqual([]);
  });

  test('empty allowlist: nothing is touched', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing('');
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(cf.calls).toEqual([]);
  });

  test('needs a second reading at least 10 minutes later before acting', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(5));
    expect(mutations(cf.calls)).toEqual([]);
    await run(env, cf.fetchFn, later(15));
    expect(cf.world.domains.map((d) => d.hostname)).toEqual(['api.todus.app']);
  });

  test('a protected Worker accidentally allowlisted is never touched', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing('todus-server-v1-production, chess, todus-budget-guard', { ENFORCEMENT_STUB: 'on' });
    await run(env, cf.fetchFn);
    const state = await run(env, cf.fetchFn, later(15));
    expect(state.enforcement.refused).toEqual(['todus-budget-guard', 'todus-server-v1-production']);
    expect(cf.world.domains.map((d) => d.hostname)).toEqual(['api.todus.app']);
    expect(cf.world.routes).toHaveLength(1);
    expect(cf.world.subdomain['todus-server-v1-production']).toEqual({ enabled: true, previews_enabled: true });
    expect(cf.world.schedules['todus-server-v1-production']).toHaveLength(1);
    expect(cf.world.queues[0].settings.delivery_paused).toBe(false);
    expect(cf.world.deployed['todus-server-v1-production'].stub).toBe(false);
    expect(cf.calls.some((c) => c.includes('todus-server-v1-production') && !c.startsWith('GET'))).toBe(false);
    expect(cf.calls.some((c) => c.includes('todus-budget-guard'))).toBe(false);
  });

  test('cuts the allowlisted game, stores verified restore data, and swaps no code unless approved', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    await run(env, cf.fetchFn);
    const state = await run(env, cf.fetchFn, later(15));
    expect(state.enforcement.active).toBe(true);
    expect(cf.world.subdomain.chess).toEqual({ enabled: false, previews_enabled: false });
    expect(cf.world.schedules.chess).toEqual([]);
    expect(cf.world.queues[1].settings.delivery_paused).toBe(true);
    expect(cf.world.uploads).toEqual([]);
    const saved = JSON.parse(env.STATE.data.get(SAVED_KEY)!);
    expect(saved.domains[0].hostname).toBe('chess.ludvighedin.com');
    expect(saved.schedules.chess).toEqual(['*/30 * * * *']);
    expect(subjects()).toContain('Budget guard switched Workers off');
  });

  test('the stub swap needs its own switch', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing('chess', { ENFORCEMENT_STUB: 'on' });
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    expect(cf.world.uploads).toHaveLength(1);
    expect(cf.world.uploads[0]).toStartWith('chess:');
    expect(cf.world.uploads[0]).toContain('export class Room extends DurableObject');
  });

  test('no restore data, no cut', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    env.STATE.failPutKey = SAVED_KEY;
    await run(env, cf.fetchFn);
    const state = await run(env, cf.fetchFn, later(15));
    expect(mutations(cf.calls)).toEqual([]);
    expect(state.enforcement.lastErrors?.[0]).toContain('save restore data');
    expect(subjects()).toContain('Budget guard: enforcement had errors');
  });

  test('concurrent runs: only one acts', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    await run(env, cf.fetchFn);
    await Promise.all([run(env, cf.fetchFn, later(15)), run(env, cf.fetchFn, later(15))]);
    expect(cf.calls.filter((c) => c.startsWith('DELETE /accounts/acc/workers/domains')).length).toBe(1);
  });

  test('a held lock makes a later run skip', async () => {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing();
    await run(env, cf.fetchFn);
    env.STATE.data.set(LOCK_KEY, JSON.stringify({ runId: 'other', at: later(14).toISOString() }));
    await run(env, cf.fetchFn, later(15));
    expect(mutations(cf.calls)).toEqual([]);
  });

  test('partial failure: the rest is still cut, errors are reported, protected untouched', async () => {
    const cf = fakeCloudflare(r2Burn(), { failRest: (method, path) => method === 'DELETE' && path.includes('/domains/') });
    const env = enforcing();
    await run(env, cf.fetchFn);
    const state = await run(env, cf.fetchFn, later(15));
    expect(state.enforcement.lastErrors?.[0]).toContain('detach chess.ludvighedin.com');
    expect(cf.world.schedules.chess).toEqual([]);
    expect(cf.world.subdomain['todus-server-v1-production'].enabled).toBe(true);
    expect(subjects()).toContain('Budget guard: enforcement had errors');
  });
});

describe('restore', () => {
  async function cutChess(swap = true) {
    const cf = fakeCloudflare(r2Burn());
    const env = enforcing('chess', { ENFORCEMENT_STUB: swap ? 'on' : 'off' });
    await run(env, cf.fetchFn);
    await run(env, cf.fetchFn, later(15));
    return { cf, saved: JSON.parse(env.STATE.data.get(SAVED_KEY)!) };
  }

  test('puts everything back, and a second run changes nothing', async () => {
    const { cf, saved } = await cutChess();
    const api = new CloudflareApi(cf.fetchFn, 't', 'acc', 1000);
    const result = await restoreAll(api, saved);
    expect(result.errors).toEqual([]);
    expect(cf.world.domains.map((d) => d.hostname).sort()).toEqual(['api.todus.app', 'chess.ludvighedin.com']);
    expect(cf.world.subdomain.chess).toEqual({ enabled: true, previews_enabled: false });
    expect(cf.world.schedules.chess).toEqual([{ cron: '*/30 * * * *' }]);
    expect(cf.world.queues[1].settings.delivery_paused).toBe(false);
    expect(cf.world.deployed.chess).toEqual({ id: 'v-chess', stub: false });
    const again = await restoreAll(api, saved);
    expect(again.skipped).toContain('domain chess.ludvighedin.com');
    expect(again.skipped).toContain('code chess');
  });

  test('keeps code someone redeployed after the cut', async () => {
    const { cf, saved } = await cutChess();
    cf.world.deployed.chess = { id: 'v-newer', stub: false };
    const result = await restoreAll(new CloudflareApi(cf.fetchFn, 't', 'acc', 1000), saved);
    expect(result.skipped).toContain('code chess');
    expect(cf.world.deployed.chess.id).toBe('v-newer');
  });

  test('a failing step is reported and the other steps still run', async () => {
    const { cf, saved } = await cutChess(false);
    const broken = fakeCloudflare({}, { failRest: (method, path) => method === 'PUT' && path === '/accounts/acc/workers/domains' });
    Object.assign(broken.world, cf.world);
    const result = await restoreAll(new CloudflareApi(broken.fetchFn, 't', 'acc', 1000), saved);
    expect(result.errors[0]).toContain('domain chess.ludvighedin.com');
    expect(broken.world.schedules.chess).toEqual([{ cron: '*/30 * * * *' }]);
  });
});
