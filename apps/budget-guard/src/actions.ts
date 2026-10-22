// The kill switch, in two phases.
//  1. Close every way in: Workers Custom Domains, zone routes, workers.dev and preview URLs,
//     cron triggers and queue delivery. Requests that never reach a Worker are not billed.
//  2. Swap every Worker's code for a stub (see stub.ts). That also stops what is already running
//     inside: Durable Object alarms and loops, open WebSockets, Workflow instances.
// What was removed is saved before each phase so `scripts/restore.ts` can put it back exactly.
// Nothing is deleted: data in Durable Objects, KV, R2, D1 and Queues stays untouched.
//
// Pages Functions are not touched: Cloudflare has no API that switches them off (see README).

import { STUB_TAG, stubSource, stubUpload } from './stub';

const API = 'https://api.cloudflare.com/client/v4';

type Fetch = typeof fetch;

export interface SavedDomain {
  hostname: string;
  service: string;
  zone_id: string;
  environment: string;
}
export interface SavedRoute {
  zoneId: string;
  pattern: string;
  script: string;
}
export interface SavedVersion {
  version_id: string;
  percentage: number;
}
export interface SavedState {
  domains: SavedDomain[];
  routes: SavedRoute[];
  /** Script name to its workers.dev / preview URL flags before the trip. */
  subdomains: Record<string, { enabled: boolean; previews_enabled: boolean }>;
  /** Script name to its cron expressions before the trip. */
  schedules: Record<string, string[]>;
  /** Queue id to name, for queues the guard paused. */
  queues: Record<string, string>;
  /** Script name to the real versions that were deployed before the stub. */
  versions: Record<string, SavedVersion[]>;
}

export const emptySaved = (): SavedState => ({
  domains: [],
  routes: [],
  subdomains: {},
  schedules: {},
  queues: {},
  versions: {},
});

/**
 * Union of two restore records. Never drops anything: the first record wins for settings
 * captured before the trip, except versions, where the later real deploy is the one to restore.
 */
export function mergeSaved(a: Partial<SavedState>, b: Partial<SavedState>): SavedState {
  const out = emptySaved();
  for (const d of [...(a.domains ?? []), ...(b.domains ?? [])]) {
    if (!out.domains.some((x) => x.hostname === d.hostname)) out.domains.push(d);
  }
  for (const r of [...(a.routes ?? []), ...(b.routes ?? [])]) {
    if (!out.routes.some((x) => x.zoneId === r.zoneId && x.pattern === r.pattern)) out.routes.push(r);
  }
  out.subdomains = { ...b.subdomains, ...a.subdomains };
  out.schedules = { ...b.schedules, ...a.schedules };
  out.queues = { ...a.queues, ...b.queues };
  out.versions = { ...a.versions, ...b.versions };
  return out;
}

/** Scripts the guard never touches: itself and any other copy of the guard. */
export const isGuardScript = (name: string) => name.startsWith('todus-budget-guard');

/** Thrown when a run has used its share of outgoing requests; the next run carries on. */
export class BudgetSpent extends Error {}

/**
 * Workers Free allows 50 outgoing requests per invocation (Paid: 10,000). The guard stops short
 * of the limit and finishes the job over the next runs, one minute apart.
 */
export const DEFAULT_REQUEST_BUDGET = 45;

export class CloudflareApi {
  private readonly fetchFn: Fetch;
  private used = 0;

  constructor(
    fetchFn: Fetch,
    private readonly token: string,
    readonly accountId: string,
    private readonly budget = DEFAULT_REQUEST_BUDGET,
  ) {
    // Workers' fetch throws "Illegal invocation" when called as a method of another object.
    const call = ((input: RequestInfo | URL, init?: RequestInit) => fetchFn(input, init)) as Fetch;
    this.fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (this.used >= this.budget) throw new BudgetSpent(`request budget of ${this.budget} used`);
      this.used += 1;
      return call(input, init);
    }) as Fetch;
  }

  get requestsUsed(): number {
    return this.used;
  }

  private async send<T>(method: string, path: string, body: BodyInit | undefined, json: boolean): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
    if (json) headers['Content-Type'] = 'application/json';
    const res = await this.fetchFn(`${API}${path}`, { method, headers, body });
    const parsed = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || parsed.success === false) {
      const detail = parsed.errors?.map((e: any) => `${e.code}: ${e.message}`).join('; ') || res.statusText;
      throw new Error(`${method} ${path} -> ${res.status} ${detail}`);
    }
    return parsed.result as T;
  }

  call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    return this.send<T>(method, path, body === undefined ? undefined : JSON.stringify(body), true);
  }

  upload<T = any>(path: string, form: FormData): Promise<T> {
    return this.send<T>('PUT', path, form, false);
  }

  /** Follows Cloudflare's page-based pagination. */
  async list<T = any>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page < 50; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const res = await this.fetchFn(`${API}${path}${sep}page=${page}&per_page=50`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      const json = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || json.success === false) {
        const detail = json.errors?.map((e: any) => `${e.code}: ${e.message}`).join('; ') || res.statusText;
        throw new Error(`GET ${path} -> ${res.status} ${detail}`);
      }
      const items = Array.isArray(json.result) ? json.result : (json.result?.queues ?? []);
      out.push(...items);
      const info = json.result_info;
      if (!info || items.length === 0 || (info.total_pages ?? 1) <= page) break;
    }
    return out;
  }
}

export interface KillResult {
  saved: SavedState;
  actions: string[];
  errors: string[];
  /** True when the request budget ran out; the next run continues where this one stopped. */
  unfinished: boolean;
}

/**
 * Finds what is still reachable or running, stores the restore data via `persist` before each
 * cut, then cuts it. Safe to repeat: once everything is cut, a run changes nothing.
 *
 * Custom domains, the biggest way in, are always handled first. Everything else is a list of
 * small units visited from a rotating start (`offset`), so with a small request budget every unit
 * is still reached within a few runs.
 */
export async function killAll(
  api: CloudflareApi,
  persist: (saved: SavedState) => Promise<void>,
  /** Test deployments only: limit the kill to these scripts. Production leaves this empty. */
  only: string[] = [],
  offset = 0,
): Promise<KillResult> {
  const a = api.accountId;
  const errors: string[] = [];
  const actions: string[] = [];
  let saved = emptySaved();
  const inScope = (script: string | undefined): script is string =>
    !!script && !isGuardScript(script) && (only.length === 0 || only.includes(script));

  /** Stores restore data before a cut. Stopping the spend matters more than an easy restore. */
  const record = async (patch: Partial<SavedState>) => {
    saved = mergeSaved(saved, patch);
    try {
      await persist(saved);
    } catch (error) {
      errors.push(`save restore data: ${(error as Error).message}`);
      console.log(JSON.stringify({ budgetGuard: 'unsaved-restore-data', saved }));
    }
  };
  const cut = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
      actions.push(what);
    } catch (error) {
      if (error instanceof BudgetSpent) throw error;
      errors.push(`${what}: ${(error as Error).message}`);
    }
  };
  /** Runs a read; a failure is recorded and the unit is skipped this run. */
  const read = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof BudgetSpent) throw error;
      errors.push(`${what}: ${(error as Error).message}`);
      return undefined;
    }
  };

  let unfinished = false;
  try {
    const domains = (await read('list custom domains', () => api.list<any>(`/accounts/${a}/workers/domains`))) ?? [];
    for (const d of domains) {
      if (!inScope(d.service)) continue;
      await record({
        domains: [{ hostname: d.hostname, service: d.service, zone_id: d.zone_id, environment: d.environment }],
      });
      await cut(`detach ${d.hostname}`, () => api.call('DELETE', `/accounts/${a}/workers/domains/${d.id}`));
    }

    const listed = (await read('list scripts', () => api.list<any>(`/accounts/${a}/workers/scripts`))) ?? [];
    if (listed.length === 0 && !errors.some((e) => e.startsWith('list scripts'))) errors.push('list scripts: none returned');
    const scripts = listed.map((x) => String(x.id)).filter(inScope).sort();

    const ingress: Array<() => Promise<void>> = [];
    for (const name of scripts) {
      ingress.push(async () => {
        const sub = await read(`read workers.dev ${name}`, () =>
          api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/subdomain`),
        );
        if (!sub || !(sub.enabled || sub.previews_enabled)) return;
        await record({ subdomains: { [name]: { enabled: !!sub.enabled, previews_enabled: !!sub.previews_enabled } } });
        await cut(`disable workers.dev ${name}`, () =>
          api.call('POST', `/accounts/${a}/workers/scripts/${name}/subdomain`, { enabled: false, previews_enabled: false }),
        );
      });
      ingress.push(async () => {
        const sched = await read(`read crons ${name}`, () =>
          api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/schedules`),
        );
        const crons: string[] = (sched?.schedules ?? []).map((c: any) => c.cron);
        if (crons.length === 0) return;
        await record({ schedules: { [name]: crons } });
        await cut(`remove crons ${name}`, () => api.call('PUT', `/accounts/${a}/workers/scripts/${name}/schedules`, []));
      });
    }
    ingress.push(async () => {
      const queues = (await read('list queues', () => api.list<any>(`/accounts/${a}/queues`))) ?? [];
      for (const q of queues) {
        if (q.settings?.delivery_paused) continue;
        const consumers: string[] = (q.consumers ?? []).map((c: any) => c.script ?? c.service).filter(Boolean);
        if (only.length > 0 && !consumers.some((c) => only.includes(c))) continue;
        await record({ queues: { [q.queue_id]: q.queue_name } });
        await cut(`pause queue ${q.queue_name}`, () =>
          api.call('PATCH', `/accounts/${a}/queues/${q.queue_id}`, {
            queue_name: q.queue_name,
            settings: { ...q.settings, delivery_paused: true },
          }),
        );
      }
    });
    ingress.push(async () => {
      const zones = (await read('list zones', () => api.list<any>(`/zones?account.id=${a}`))) ?? [];
      for (const z of zones) {
        const routes = (await read(`list routes ${z.name}`, () => api.list<any>(`/zones/${z.id}/workers/routes`))) ?? [];
        for (const r of routes) {
          if (!inScope(r.script)) continue;
          await record({ routes: [{ zoneId: z.id, pattern: r.pattern, script: r.script }] });
          await cut(`remove route ${r.pattern}`, () => api.call('DELETE', `/zones/${z.id}/workers/routes/${r.id}`));
        }
      }
    });

    // Class lists for the stub are read once per run, only if a swap needs them.
    let classLists: { namespaces: any[]; workflows: any[] } | undefined;
    const lists = async () => {
      classLists ??= {
        namespaces:
          (await read('list durable objects', () => api.list<any>(`/accounts/${a}/workers/durable_objects/namespaces`))) ?? [],
        workflows: (await read('list workflows', () => api.list<any>(`/accounts/${a}/workflows`))) ?? [],
      };
      return classLists;
    };
    const swaps: Array<() => Promise<void>> = scripts.map((name) => async () => {
      const deployments = await read(`read deployment ${name}`, () =>
        api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/deployments`),
      );
      const versions: SavedVersion[] = (deployments?.deployments?.[0]?.versions ?? []).map((v: any) => ({
        version_id: String(v.version_id),
        percentage: Number(v.percentage),
      }));
      if (versions.length === 0) return;
      if (versions.length === 1) {
        const version = await read(`read version ${name}`, () =>
          api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/versions/${versions[0].version_id}`),
        );
        if (!version || version.annotations?.['workers/tag'] === STUB_TAG) return;
      }
      // Class names come from two places, so one missing permission cannot drop a class.
      const { namespaces, workflows } = await lists();
      const settings = await read(`read settings ${name}`, () =>
        api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/settings`),
      );
      const bindings: any[] = settings?.bindings ?? [];
      const own = (b: any) => !b.script_name || b.script_name === name;
      const source = stubSource(
        [
          ...namespaces.filter((n) => n.script === name).map((n) => String(n.class)),
          ...bindings.filter((b) => b.type === 'durable_object_namespace' && own(b)).map((b) => String(b.class_name)),
        ],
        [
          ...workflows.filter((w) => w.script_name === name).map((w) => String(w.class_name)),
          ...bindings.filter((b) => b.type === 'workflow' && own(b)).map((b) => String(b.class_name)),
        ],
      );
      // The latest real deploy is what a restore should bring back.
      await record({ versions: { [name]: versions } });
      await cut(`swap in stub ${name}`, () => api.upload(`/accounts/${a}/workers/scripts/${name}`, stubUpload(source)));
    });

    // One rotating list, so no unit can be starved when the budget is small. Either kind of
    // unit stops billing on its own: a cut way in, or code that only answers 503.
    const units = [...ingress, ...swaps];
    const start = units.length ? offset % units.length : 0;
    for (let i = 0; i < units.length; i++) await units[(start + i) % units.length]();
  } catch (error) {
    if (!(error instanceof BudgetSpent)) throw error;
    unfinished = true;
  }

  return { saved, actions, errors, unfinished };
}
