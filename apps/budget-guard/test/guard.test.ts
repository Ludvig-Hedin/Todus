import { describe, expect, test } from 'bun:test';
import { loadConfig, runCheck, type Env } from '../src/index';
import { parseSums } from '../src/usage';

class MemoryKV {
  data = new Map<string, string>();
  failGet = false;
  failPut = false;
  async get(key: string) {
    if (this.failGet) throw new Error('kv down');
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string) {
    if (this.failPut) throw new Error('kv down');
    this.data.set(key, value);
  }
}

const NOW = new Date('2026-10-22T20:30:00Z');

// One recent invocation, like the guard's own cron run, so analytics look fresh.
const emptyAccount = () => ({
  w: [{ sum: { requests: 1, cpuTimeUs: 0 }, dimensions: { datetimeHour: '2026-10-22T20:00:00Z' } }],
  pf: [], doi: [], dop: [], kv: [], r2: [], q: [], vq: [], d1: [], wf: [], br: [], ct: [], ai: [],
  r2s: [], kvs: [], dos: [], dosql: [], vs: [], d1s: [],
});

/** Fake Cloudflare: GraphQL returns `usage`; REST mimics one domain, one script and one queue. */
function fakeCloudflare(usage: Record<string, unknown>, opts: { graphqlError?: string; httpStatus?: number } = {}) {
  const calls: string[] = [];
  const world = {
    domains: [{ id: 'd1', hostname: 'api.todus.app', service: 'server', zone_id: 'z1', environment: 'production' }],
    routes: [{ id: 'r1', pattern: 'todus.app/x*', script: 'web' }],
    subdomain: { enabled: true, previews_enabled: true },
    schedules: [{ cron: '0 * * * *' }],
    queue: { queue_id: 'q1', queue_name: 'thread-queue-prod', settings: { delivery_paused: false } },
    deployed: { version_id: 'v-real', stub: false },
    uploads: [] as string[],
  };
  const ok = (result: unknown, info?: unknown) =>
    new Response(JSON.stringify({ success: true, result, result_info: info }), { status: 200 });
  // A plain function (not an arrow) so it can check `this` like the Workers runtime does.
  const fetchFn = async function (this: unknown, url: string, init?: RequestInit) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    const method = init?.method ?? 'GET';
    const path = url.replace('https://api.cloudflare.com/client/v4', '').replace(/[?&]page=.*$/, '');
    calls.push(`${method} ${path}`);
    if (path === '/graphql') {
      if (opts.httpStatus) return new Response('nope', { status: opts.httpStatus });
      if (opts.graphqlError) return new Response(JSON.stringify({ errors: [{ message: opts.graphqlError }] }));
      return new Response(JSON.stringify({ data: { viewer: { accounts: [{ ...emptyAccount(), ...usage }] } } }));
    }
    if (path === '/accounts/acc/workers/domains' && method === 'GET') return ok(world.domains);
    if (path === '/accounts/acc/workers/domains/d1' && method === 'DELETE') {
      world.domains = [];
      return ok(null);
    }
    if (path === '/zones?account.id=acc') return ok([{ id: 'z1', name: 'todus.app' }]);
    if (path === '/zones/z1/workers/routes' && method === 'GET') return ok(world.routes);
    if (path === '/zones/z1/workers/routes/r1' && method === 'DELETE') {
      world.routes = [];
      return ok(null);
    }
    if (path === '/accounts/acc/workers/scripts') return ok([{ id: 'server' }, { id: 'todus-budget-guard' }]);
    if (path === '/accounts/acc/workers/scripts/server/subdomain') {
      if (method === 'POST') world.subdomain = JSON.parse(String(init?.body));
      return ok(world.subdomain);
    }
    if (path === '/accounts/acc/workers/scripts/server/schedules') {
      if (method === 'PUT') world.schedules = [];
      return ok({ schedules: world.schedules });
    }
    if (path === '/accounts/acc/workers/durable_objects/namespaces') {
      return ok([{ script: 'server', class: 'ZeroAgent' }, { script: 'other', class: 'Nope' }]);
    }
    if (path === '/accounts/acc/workflows') return ok([{ script_name: 'server', class_name: 'SyncWorkflow' }]);
    if (path === '/accounts/acc/workers/scripts/server/deployments' && method === 'GET') {
      return ok({ deployments: [{ versions: [{ version_id: world.deployed.version_id, percentage: 100 }] }] });
    }
    if (path === '/accounts/acc/workers/scripts/server/settings') {
      return ok({ bindings: [{ type: 'durable_object_namespace', name: 'X', class_name: 'FromBinding' }, { type: 'durable_object_namespace', name: 'Y', class_name: 'Elsewhere', script_name: 'other' }] });
    }
    if (path.startsWith('/accounts/acc/workers/scripts/server/versions/')) {
      return ok({ annotations: world.deployed.stub ? { 'workers/tag': 'budget-guard-stub' } : {} });
    }
    if (path === '/accounts/acc/workers/scripts/server' && method === 'PUT') {
      const form = init?.body as FormData;
      world.uploads.push(await (form.get('stub.mjs') as Blob).text());
      world.deployed = { version_id: 'v-stub', stub: true };
      return ok({});
    }
    if (path === '/accounts/acc/queues' && method === 'GET') return ok([world.queue]);
    if (path === '/accounts/acc/queues/q1' && method === 'PATCH') {
      world.queue = { ...world.queue, settings: JSON.parse(String(init?.body)).settings };
      return ok(world.queue);
    }
    return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: `unexpected ${method} ${path}` }] }), {
      status: 404,
    });
  } as unknown as typeof fetch;
  return { fetchFn, calls, world };
}

const makeEnv = (kv = new MemoryKV()): Env & { STATE: MemoryKV } =>
  ({ STATE: kv, CF_API_TOKEN: 't', ACCOUNT_ID: 'acc' }) as any;

const hourRow = (iso: string, sum: Record<string, number>, extra: Record<string, string> = {}) => ({
  sum,
  dimensions: { datetimeHour: iso, ...extra },
});

describe('runCheck', () => {
  test('quiet account: no trip, nothing touched', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T19:00:00Z', { requests: 500, cpuTimeUs: 1000 })] });
    const env = makeEnv();
    const state = await runCheck(env, cf.fetchFn, NOW);
    expect(state.tripped).toBe(false);
    expect(cf.calls.filter((c) => !c.endsWith('/graphql'))).toEqual([]);
  });

  test('flood trips, cuts every way in and swaps the code, not itself', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000, cpuTimeUs: 0 })] });
    const env = makeEnv();
    const state = await runCheck(env, cf.fetchFn, NOW);
    expect(state.tripped).toBe(true);
    expect(cf.world.domains).toEqual([]);
    expect(cf.world.routes).toEqual([]);
    expect(cf.world.subdomain).toEqual({ enabled: false, previews_enabled: false });
    expect(cf.world.schedules).toEqual([]);
    expect(cf.world.queue.settings.delivery_paused).toBe(true);
    expect(cf.calls.some((c) => c.includes('/scripts/todus-budget-guard'))).toBe(false);
    // The stub keeps the server's own Durable Object and Workflow classes, nobody else's.
    expect(cf.world.uploads).toHaveLength(1);
    expect(cf.world.uploads[0]).toContain('export class ZeroAgent extends DurableObject');
    expect(cf.world.uploads[0]).toContain('export class SyncWorkflow extends WorkflowEntrypoint');
    expect(cf.world.uploads[0]).toContain('export class FromBinding extends DurableObject');
    expect(cf.world.uploads[0]).not.toContain('Nope');
    expect(cf.world.uploads[0]).not.toContain('Elsewhere');
    // Restore data is stored.
    const stored = JSON.parse(env.STATE.data.get('saved')!);
    expect(stored.domains[0].hostname).toBe('api.todus.app');
    expect(stored.routes[0].pattern).toBe('todus.app/x*');
    expect(stored.subdomains.server).toEqual({ enabled: true, previews_enabled: true });
    expect(stored.schedules.server).toEqual(['0 * * * *']);
    expect(stored.queues.q1).toBe('thread-queue-prod');
    expect(stored.versions.server).toEqual([{ version_id: 'v-real', percentage: 100 }]);
    expect(JSON.parse(env.STATE.data.get('last-kill')!).errors).toEqual([]);
  });

  test('a stale tripped read never writes over a restore', async () => {
    const cf = fakeCloudflare({});
    // Everything is already cut, as during the restore wait.
    cf.world.domains = [];
    cf.world.routes = [];
    cf.world.subdomain = { enabled: false, previews_enabled: false };
    cf.world.schedules = [];
    cf.world.queue.settings.delivery_paused = true;
    const staleTripped = JSON.stringify({ tripped: true, reasons: ['old'], saved: { domains: [], routes: [], subdomains: {}, schedules: {}, queues: {} }, hardFailures: 0, softFailures: 0 });
    const restored = JSON.stringify({ tripped: false, reasons: [], restoredAt: 'now' });
    // The KV read returns the stale value, but the stored value is the restore.
    const kv = new MemoryKV();
    kv.data.set('state', restored);
    kv.get = async (key: string) => (key === 'state' ? staleTripped : null);
    cf.world.deployed = { version_id: 'v-stub', stub: true };
    await runCheck(makeEnv(kv), cf.fetchFn, NOW);
    expect(kv.data.get('state')).toBe(restored);
    expect(cf.world.uploads).toHaveLength(0);
  });

  test('a failing kill is recorded in the stored state', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000 })] });
    const broken = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch;
    const env = makeEnv();
    // Usage read succeeds through cf, every REST call fails.
    const graphql = cf.fetchFn;
    const mixed = (async (url: string, init?: RequestInit) =>
      String(url).endsWith('/graphql') ? graphql(url, init) : broken(url, init)) as unknown as typeof fetch;
    const state = await runCheck(env, mixed, NOW);
    expect(state.tripped).toBe(true);
    expect(JSON.parse(env.STATE.data.get('last-kill')!).errors.length).toBeGreaterThan(0);
  });

  test('stays tripped, keeps restore data, and re-cuts anything turned back on', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000 })] });
    const env = makeEnv();
    await runCheck(env, cf.fetchFn, NOW);
    // Someone redeploys new real code and workers.dev comes back.
    cf.world.subdomain = { enabled: true, previews_enabled: false };
    cf.world.deployed = { version_id: 'v-newer', stub: false };
    const state = await runCheck(env, cf.fetchFn, new Date(NOW.getTime() + 60_000));
    expect(state.tripped).toBe(true);
    expect(cf.world.subdomain).toEqual({ enabled: false, previews_enabled: false });
    expect(cf.world.uploads).toHaveLength(2);
    const stored = JSON.parse(env.STATE.data.get('saved')!);
    // The original flags are kept, not overwritten with the half-restored ones...
    expect(stored.subdomains.server).toEqual({ enabled: true, previews_enabled: true });
    // ...but the newest real code is the one to restore.
    expect(stored.versions.server).toEqual([{ version_id: 'v-newer', percentage: 100 }]);
    // A third run finds nothing left and swaps nothing.
    await runCheck(env, cf.fetchFn, new Date(NOW.getTime() + 120_000));
    expect(cf.world.uploads).toHaveLength(2);
  });

  test('restore data is never shrunk by a later trip', async () => {
    const env = makeEnv();
    const first = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000 })] });
    await runCheck(env, first.fetchFn, NOW);
    // State is lost (e.g. a KV read failed) and the guard trips again with everything already cut.
    env.STATE.data.delete('state');
    await runCheck(env, first.fetchFn, new Date(NOW.getTime() + 60_000));
    const stored = JSON.parse(env.STATE.data.get('saved')!);
    expect(stored.domains).toHaveLength(1);
    expect(stored.versions.server[0].version_id).toBe('v-real');
  });

  const minute = (i: number) => new Date(NOW.getTime() + i * 60_000);

  test('bad token trips after 5 minutes of failures', async () => {
    const cf = fakeCloudflare({}, { graphqlError: 'Authentication error' });
    const env = makeEnv();
    for (let i = 0; i < 4; i++) expect((await runCheck(env, cf.fetchFn, minute(i))).tripped, `run ${i}`).toBe(false);
    expect((await runCheck(env, cf.fetchFn, minute(4))).tripped).toBe(true);
  });

  test('rate limits get 15 minutes before tripping', async () => {
    const cf = fakeCloudflare({}, { graphqlError: 'Rate limiter budget depleted. Please try again after 5 minutes.' });
    const env = makeEnv();
    for (let i = 0; i < 14; i++) expect((await runCheck(env, cf.fetchFn, minute(i))).tripped, `run ${i}`).toBe(false);
    expect((await runCheck(env, cf.fetchFn, minute(14))).tripped).toBe(true);
  });

  test('stale reads that lose failure counts still trip on time', async () => {
    const cf = fakeCloudflare({}, { graphqlError: 'Authentication error' });
    const env = makeEnv();
    await runCheck(env, cf.fetchFn, minute(0));
    const firstFailure = env.STATE.data.get('state')!;
    // Every later read returns the state written after the first failure (a stale cache).
    const realGet = env.STATE.get.bind(env.STATE);
    env.STATE.get = async (key: string) => (key === 'state' ? firstFailure : realGet(key));
    for (let i = 1; i < 4; i++) expect((await runCheck(env, cf.fetchFn, minute(i))).tripped).toBe(false);
    expect((await runCheck(env, cf.fetchFn, minute(4))).tripped).toBe(true);
  });

  test('a big account is cut over several runs within the request budget', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000 })] });
    const env = makeEnv();
    env.REQUEST_BUDGET = '10'; // fixed 2 + the largest unit (a code swap, 6)
    await runCheck(env, cf.fetchFn, NOW);
    // Domains come first and fit in the first run.
    expect(cf.world.domains).toEqual([]);
    for (let i = 1; i < 12; i++) await runCheck(env, cf.fetchFn, minute(i));
    expect(cf.world.subdomain).toEqual({ enabled: false, previews_enabled: false });
    expect(cf.world.schedules).toEqual([]);
    expect(cf.world.queue.settings.delivery_paused).toBe(true);
    expect(cf.world.routes).toEqual([]);
    expect(cf.world.uploads).toHaveLength(1);
  });

  test('a good read resets the failure count', async () => {
    const env = makeEnv();
    const bad = fakeCloudflare({}, { httpStatus: 500 });
    for (let i = 0; i < 10; i++) await runCheck(env, bad.fetchFn, new Date(NOW.getTime() + i * 60_000));
    const good = fakeCloudflare({});
    const state = await runCheck(env, good.fetchFn, NOW);
    expect(state.softFailures).toBe(0);
    expect(state.tripped).toBe(false);
  });

  test('missing dataset in the response counts as a failure, not as zero usage', async () => {
    const cf = fakeCloudflare({ r2: undefined });
    const env = makeEnv();
    const state = await runCheck(env, cf.fetchFn, NOW);
    expect(state.hardFailures).toBe(1);
  });

  test('stale analytics count as a soft failure', async () => {
    const cf = fakeCloudflare({ w: [hourRow('2026-10-21T10:00:00Z', { requests: 5 })] });
    const state = await runCheck(makeEnv(), cf.fetchFn, NOW);
    expect(state.softFailures).toBe(1);
    expect(state.lastError).toContain('stale');
  });

  test('a full page of rows counts as a failure, not as a smaller total', async () => {
    const rows = Array.from({ length: 1000 }, () => hourRow('2026-10-22T20:00:00Z', { requests: 1 }));
    const cf = fakeCloudflare({ w: rows });
    const state = await runCheck(makeEnv(), cf.fetchFn, NOW);
    expect(state.hardFailures).toBe(1);
    expect(state.lastError).toContain('row limit');
  });

  test('forceTrip override trips at once', async () => {
    const env = makeEnv();
    env.STATE.data.set('overrides', JSON.stringify({ forceTrip: true }));
    const cf = fakeCloudflare({});
    expect((await runCheck(env, cf.fetchFn, NOW)).tripped).toBe(true);
  });

  test('broken KV still lets the guard trip and kill', async () => {
    const kv = new MemoryKV();
    kv.failGet = true;
    kv.failPut = true;
    const cf = fakeCloudflare({ w: [hourRow('2026-10-22T20:00:00Z', { requests: 200_000 })] });
    const state = await runCheck(makeEnv(kv), cf.fetchFn, NOW);
    expect(state.tripped).toBe(true);
    expect(cf.world.domains).toEqual([]);
  });

  test('corrupt state is treated as tripped', async () => {
    const env = makeEnv();
    env.STATE.data.set('state', '{not json');
    const cf = fakeCloudflare({});
    expect((await runCheck(env, cf.fetchFn, NOW)).tripped).toBe(true);
  });
});

describe('self-test', () => {
  test('refuses any target that is not a canary', async () => {
    const cf = fakeCloudflare({});
    const env = makeEnv();
    env.STATE.data.set('overrides', JSON.stringify({ selfTestScript: 'server' }));
    await runCheck(env, cf.fetchFn, NOW);
    expect(cf.world.domains).toHaveLength(1);
    expect(cf.world.uploads).toHaveLength(0);
    expect(env.STATE.data.get('self-test-result')).toBeUndefined();
  });

  test('runs once per overrides value', async () => {
    const cf = fakeCloudflare({});
    const env = makeEnv();
    env.STATE.data.set('overrides', JSON.stringify({ selfTestScript: 'budget-guard-canary3' }));
    await runCheck(env, cf.fetchFn, NOW);
    expect(JSON.parse(env.STATE.data.get('self-test-result')!).errors).toEqual([]);
    const calls = cf.calls.length;
    await runCheck(env, cf.fetchFn, NOW);
    expect(cf.calls.filter((c) => !c.endsWith('/graphql')).length).toBe(cf.calls.slice(0, calls).filter((c) => !c.endsWith('/graphql')).length);
  });
});

describe('overrides', () => {
  test('can only tighten', async () => {
    const kv = new MemoryKV();
    kv.data.set('overrides', JSON.stringify({ quotaTripFraction: 5, tripOverageUsd: 1000, hourlyBurstFraction: 0.001 }));
    const { config } = await loadConfig(kv);
    expect(config.quotaTripFraction).toBe(0.8);
    expect(config.tripOverageUsd).toBe(0.5);
    expect(config.hourlyBurstFraction).toBe(0.001);
  });

  test('garbage overrides trip', async () => {
    const kv = new MemoryKV();
    kv.data.set('overrides', 'garbage');
    expect((await loadConfig(kv)).forceTrip).toBe(true);
  });
});

describe('parseSums', () => {
  test('splits recent hours from the month and groups AI by day', () => {
    const account = {
      ...emptyAccount(),
      w: [
        hourRow('2026-10-01T10:00:00Z', { requests: 1000, cpuTimeUs: 0 }),
        hourRow('2026-10-22T19:00:00Z', { requests: 10, cpuTimeUs: 0 }),
        hourRow('2026-10-22T20:00:00Z', { requests: 5, cpuTimeUs: 0 }),
      ],
      ai: [
        hourRow('2026-10-21T10:00:00Z', { totalNeurons: 100 }),
        hourRow('2026-10-21T11:00:00Z', { totalNeurons: 50 }),
        hourRow('2026-10-22T20:00:00Z', { totalNeurons: 7 }),
      ],
      r2: [
        hourRow('2026-10-22T20:00:00Z', { requests: 3 }, { actionType: 'PutObject' }),
        hourRow('2026-10-22T20:00:00Z', { requests: 9 }, { actionType: 'GetObject' }),
        hourRow('2026-10-22T20:00:00Z', { requests: 99 }, { actionType: 'DeleteObject' }),
      ],
    };
    const s = parseSums(account, NOW);
    expect(s.window.workers_requests).toBe(1015);
    expect(s.recent.workers_requests).toBe(15);
    expect(s.aiNeuronsByDay.sort((a, b) => a - b)).toEqual([7, 150]);
    expect(s.aiNeuronsRecent).toBe(7);
    expect(s.window.r2_class_a).toBe(3);
    expect(s.window.r2_class_b).toBe(9);
  });
});
