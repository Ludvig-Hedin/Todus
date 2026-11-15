// Fake Cloudflare account for tests: GraphQL usage plus the REST endpoints the guard uses.
// One protected-tier server (priority 3), one game (priority 1) and the guard itself.

export const hourRow = (iso: string, sum: Record<string, number>, extra: Record<string, string> = {}) => ({ sum, dimensions: { datetimeHour: iso, ...extra } });
export const row = (sum: Record<string, number>, dims: Record<string, string>) => ({ sum, dimensions: dims });

export const quietUsage = (hourIso: string) => ({
  w: [hourRow(hourIso, { requests: 4, cpuTimeUs: 0 })],
  pf: [], doi: [], dop: [], kv: [], r2: [], q: [], vq: [], d1: [], wf: [], br: [], ct: [], ai: [],
  r2s: [], kvs: [], dos: [], dosql: [], vs: [], d1s: [],
  wr: [], wm: [], wb: [], dor: [], dom: [], dpr: [], kvr: [], d1r: [], r2r: [], qr: [], wfr: [],
});

export type Mode = {
  graphqlError?: string;
  httpStatus?: number;
  throws?: boolean;
  malformed?: boolean;
  failRest?: (method: string, path: string) => boolean;
};

export const SERVER = 'todus-server-v1-production';
export const GAME = 'chess';

export function fakeCloudflare(usage: () => Record<string, unknown>, mode: Mode = {}) {
  const calls: string[] = [];
  let graphqlCalls = 0;
  const world = {
    scripts: [SERVER, GAME, 'todus-budget-guard'] as string[],
    domains: [
      { id: 'd1', hostname: 'api.todus.app', service: SERVER, zone_id: 'z1', environment: 'production' },
      { id: 'd2', hostname: 'chess.ludvighedin.com', service: GAME, zone_id: 'z2', environment: 'production' },
    ],
    routes: [{ id: 'r1', pattern: 'todus.app/*', script: SERVER }],
    subdomain: { [SERVER]: { enabled: true, previews_enabled: true }, [GAME]: { enabled: true, previews_enabled: false } } as Record<string, any>,
    schedules: { [SERVER]: [{ cron: '0 * * * *' }], [GAME]: [{ cron: '*/30 * * * *' }] } as Record<string, any[]>,
    queues: [
      { queue_id: 'q1', queue_name: 'thread-queue-prod', settings: { delivery_paused: false }, consumers: [{ script: SERVER }] },
      { queue_id: 'q2', queue_name: 'chess-moves', settings: { delivery_paused: false }, consumers: [{ script: GAME }] },
    ],
    deployed: { [SERVER]: { id: 'v-server', stub: false }, [GAME]: { id: 'v-chess', stub: false }, 'todus-budget-guard': { id: 'v-guard', stub: false } } as Record<string, { id: string; stub: boolean }>,
    bindings: {
      [SERVER]: [{ type: 'd1', database_id: 'db-server' }, { type: 'kv_namespace', namespace_id: 'kv-server' }, { type: 'ai', name: 'AI' }],
      [GAME]: [{ type: 'd1', database_id: 'db-chess' }],
    } as Record<string, any[]>,
    namespaces: [{ id: 'ns-chess', script: GAME, class: 'Room' }] as Array<{ id: string; script: string; class: string }>,
    uploads: [] as string[],
    patches: [] as string[],
  };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result, result_info: { total_pages: 1 } }), { status: 200 });
  const fetchFn = async function (this: unknown, url: string, init?: RequestInit) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    const method = init?.method ?? 'GET';
    const path = String(url).replace('https://api.cloudflare.com/client/v4', '').replace(/[?&]page=\d+.*$/, '');
    if (path === '/graphql') {
      graphqlCalls++;
      if (mode.throws) throw new Error('The operation timed out');
      if (mode.httpStatus) return new Response('nope', { status: mode.httpStatus });
      if (mode.malformed) return new Response('<html>oops</html>', { status: 200 });
      if (mode.graphqlError) return new Response(JSON.stringify({ errors: [{ message: mode.graphqlError }] }));
      return new Response(JSON.stringify({ data: { viewer: { accounts: [usage()] } } }));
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
      return new Response(null, { status: 200 });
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
    if (path === '/accounts/acc/workers/scripts' && method === 'GET') return ok(world.scripts.map((id) => ({ id })));
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/subdomain$/))) {
      if (method === 'POST') world.subdomain[m[1]] = JSON.parse(String(init?.body));
      return ok(world.subdomain[m[1]] ?? { enabled: false, previews_enabled: false });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/schedules$/))) {
      if (method === 'PUT') world.schedules[m[1]] = JSON.parse(String(init?.body));
      return ok({ schedules: world.schedules[m[1]] ?? [] });
    }
    if (path === '/accounts/acc/workers/durable_objects/namespaces') return ok(world.namespaces);
    if (path === '/accounts/acc/workflows') return ok([]);
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/deployments$/))) {
      if (method === 'POST') {
        world.deployed[m[1]] = { id: JSON.parse(String(init?.body)).versions[0].version_id, stub: false };
        return ok({});
      }
      return ok({ deployments: [{ versions: [{ version_id: world.deployed[m[1]]?.id ?? 'v0', percentage: 100 }] }] });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/settings$/))) return ok({ bindings: [] });
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/versions\?per_page=1$/))) {
      return ok({ items: [{ id: world.deployed[m[1]]?.id ?? 'v0' }] });
    }
    if ((m = path.match(/^\/accounts\/acc\/workers\/scripts\/([^/]+)\/versions\/(.+)$/))) {
      return ok({
        annotations: world.deployed[m[1]]?.stub ? { 'workers/tag': 'budget-guard-stub' } : {},
        resources: { bindings: world.bindings[m[1]] ?? [] },
      });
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
      if (method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        world.patches.push(JSON.stringify(body));
        q.settings = { ...q.settings, ...body.settings };
      }
      return ok(q);
    }
    return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: `unexpected ${method} ${path}` }] }), { status: 404 });
  } as unknown as typeof fetch;
  return { fetchFn, calls, world, graphqlCalls: () => graphqlCalls };
}

export class MemoryKV {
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
  async delete(key: string) {
    this.data.delete(key);
  }
}
