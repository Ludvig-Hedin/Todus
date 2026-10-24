// Enforcement actions. Each target Worker gets a level:
//  - background: remove its cron triggers and pause queues that only it consumes,
//  - ingress:    also detach its custom domains and routes and turn off workers.dev / previews,
//  - stub:       also replace its code with the stub (stub.ts), which stops Durable Object alarms,
//                open WebSockets and Workflow runs. Last resort; needs ENFORCEMENT_STUB.
//  1. Close every way in: Workers Custom Domains, zone routes, workers.dev and preview URLs,
//     cron triggers and queue delivery. Requests that never reach a Worker are not billed.
//  2. Swap every Worker's code for a stub (see stub.ts). That also stops what is already running
//     inside: Durable Object alarms and loops, open WebSockets, Workflow instances.
// What was removed is saved before each phase so `scripts/restore.ts` can put it back exactly.
// Nothing is deleted: data in Durable Objects, KV, R2, D1 and Queues stays untouched.
//
// Pages Functions are not touched: Cloudflare has no API that switches them off (see README).

import { isGuard } from './policy';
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

/** Thrown when a run has used its share of outgoing requests; the next run carries on. */
export class BudgetSpent extends Error {}

/** Thrown when restore data could not be stored and verified. Nothing is cut after it. */
export class RestoreUnavailable extends Error {}

/**
 * Outgoing requests one enforcement run may make. Workers Paid allows 10,000 per invocation; the
 * guard keeps far below that and finishes over the next runs if it ever runs out.
 */
export const DEFAULT_REQUEST_BUDGET = 800;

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
    const parsed = ((await res.json().catch(() => null)) ?? {}) as any;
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
      const json = ((await res.json().catch(() => null)) ?? {}) as any;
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

export type CutLevel = 'background' | 'ingress' | 'stub';
export const CUT_RANK: Record<CutLevel, number> = { background: 1, ingress: 2, stub: 3 };

export interface KillResult {
  saved: SavedState;
  actions: string[];
  errors: string[];
  /** True when the request budget ran out; the next run continues where this one stopped. */
  unfinished: boolean;
  /** True when restore data could not be stored, so the run stopped before cutting more. */
  aborted: boolean;
}

export interface KillOptions {
  /** Rotating start for the unit list, so a small request budget still reaches every unit. */
  offset?: number;
  /** Allows the `stub` level. Without it, `stub` acts as `ingress`. */
  stubAllowed?: boolean;
}

/**
 * Applies the given cut level to each Worker. Stores restore data via `persist` before every
 * cut and stops if that fails. Idempotent: once everything is cut, a run changes nothing.
 * The guard itself is always skipped.
 */
export async function killAll(
  api: CloudflareApi,
  persist: (saved: SavedState) => Promise<void>,
  targets: Record<string, CutLevel>,
  opts: KillOptions = {},
): Promise<KillResult> {
  const a = api.accountId;
  const errors: string[] = [];
  const actions: string[] = [];
  let saved = emptySaved();
  const level = (script: string | undefined): number => {
    if (!script || isGuard(script)) return 0;
    const l = targets[script];
    if (!l) return 0;
    return l === 'stub' && !opts.stubAllowed ? CUT_RANK.ingress : CUT_RANK[l];
  };
  if (!Object.keys(targets).some((t) => level(t) > 0)) return { saved, actions, errors, unfinished: false, aborted: false };

  /** Stores restore data before a cut. Without it there is no cut. */
  const record = async (patch: Partial<SavedState>) => {
    saved = mergeSaved(saved, patch);
    try {
      await persist(saved);
    } catch (error) {
      errors.push(`save restore data: ${(error as Error).message}`);
      throw new RestoreUnavailable((error as Error).message);
    }
  };
  const cut = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
      actions.push(what);
      return true;
    } catch (error) {
      if (error instanceof BudgetSpent) throw error;
      errors.push(`${what}: ${(error as Error).message}`);
      return false;
    }
  };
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
  let aborted = false;
  try {
    // Ways in first: they stop billable requests at once.
    if (Object.keys(targets).some((t) => level(t) >= CUT_RANK.ingress)) {
      const domains = (await read('list custom domains', () => api.list<any>(`/accounts/${a}/workers/domains`))) ?? [];
      for (const d of domains) {
        if (level(d.service) < CUT_RANK.ingress) continue;
        await record({ domains: [{ hostname: d.hostname, service: d.service, zone_id: d.zone_id, environment: d.environment }] });
        await cut(`detach ${d.hostname}`, () => api.call('DELETE', `/accounts/${a}/workers/domains/${d.id}`));
      }
    }

    const scripts = Object.keys(targets).filter((t) => level(t) > 0).sort();
    const units: Array<() => Promise<void>> = [];
    /** Queues whose pause is confirmed this run, for the stub-after-pause rule. */
    const pausedQueues = new Set<string>();
    let queueList: any[] | undefined;
    const queues = async () => (queueList ??= (await read('list queues', () => api.list<any>(`/accounts/${a}/queues`))) ?? []);

    for (const name of scripts) {
      units.push(async () => {
        const sched = await read(`read crons ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/schedules`));
        const crons: string[] = (sched?.schedules ?? []).map((c: any) => c.cron);
        if (crons.length === 0) return;
        await record({ schedules: { [name]: crons } });
        await cut(`remove crons ${name}`, () => api.call('PUT', `/accounts/${a}/workers/scripts/${name}/schedules`, []));
      });
      if (level(name) >= CUT_RANK.ingress) {
        units.push(async () => {
          const sub = await read(`read workers.dev ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/subdomain`));
          if (!sub || !(sub.enabled || sub.previews_enabled)) return;
          await record({ subdomains: { [name]: { enabled: !!sub.enabled, previews_enabled: !!sub.previews_enabled } } });
          await cut(`disable workers.dev ${name}`, () =>
            api.call('POST', `/accounts/${a}/workers/scripts/${name}/subdomain`, { enabled: false, previews_enabled: false }),
          );
        });
      }
    }
    units.push(async () => {
      for (const q of await queues()) {
        const consumers: string[] = (q.consumers ?? []).map((c: any) => c.script ?? c.service).filter(Boolean);
        // Pausing a queue affects every consumer, so only when all of them are targets.
        if (consumers.length === 0 || !consumers.every((c) => level(c) > 0)) continue;
        if (q.settings?.delivery_paused) {
          pausedQueues.add(q.queue_id);
          continue;
        }
        await record({ queues: { [q.queue_id]: q.queue_name } });
        // Send only the pause flag, so an existing setting the plan rejects cannot block it.
        const ok = await cut(`pause queue ${q.queue_name}`, () =>
          api.call('PATCH', `/accounts/${a}/queues/${q.queue_id}`, { settings: { delivery_paused: true } }),
        );
        if (ok) pausedQueues.add(q.queue_id);
      }
    });
    if (scripts.some((n) => level(n) >= CUT_RANK.ingress)) {
      units.push(async () => {
        const zones = (await read('list zones', () => api.list<any>(`/zones?account.id=${a}`))) ?? [];
        for (const z of zones) {
          const routes = (await read(`list routes ${z.name}`, () => api.list<any>(`/zones/${z.id}/workers/routes`))) ?? [];
          for (const r of routes) {
            if (level(r.script) < CUT_RANK.ingress) continue;
            await record({ routes: [{ zoneId: z.id, pattern: r.pattern, script: r.script }] });
            await cut(`remove route ${r.pattern}`, () => api.call('DELETE', `/zones/${z.id}/workers/routes/${r.id}`));
          }
        }
      });
    }

    let classLists: { namespaces: any[]; workflows: any[] } | undefined;
    const lists = async () => {
      classLists ??= {
        namespaces: (await read('list durable objects', () => api.list<any>(`/accounts/${a}/workers/durable_objects/namespaces`))) ?? [],
        workflows: (await read('list workflows', () => api.list<any>(`/accounts/${a}/workflows`))) ?? [],
      };
      return classLists;
    };
    const swaps = scripts
      .filter((n) => level(n) >= CUT_RANK.stub)
      .map((name) => async () => {
        // A queue consumer is swapped only after its queues are paused: the stub retries
        // messages, and retries count towards max_retries, so it could drop them otherwise.
        const consumed = (await queues()).filter((q) => (q.consumers ?? []).some((c: any) => (c.script ?? c.service) === name));
        if (consumed.some((q) => !pausedQueues.has(q.queue_id))) {
          errors.push(`swap in stub ${name}: waiting for its queues to pause`);
          return;
        }
        const deployments = await read(`read deployment ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/deployments`));
        const versions: SavedVersion[] = (deployments?.deployments?.[0]?.versions ?? []).map((v: any) => ({
          version_id: String(v.version_id),
          percentage: Number(v.percentage),
        }));
        if (versions.length === 0) return;
        // Every live version must be proven real; a stub id is never saved as the code to restore.
        for (const v of versions) {
          const version = await read(`read version ${name}`, () =>
            api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/versions/${v.version_id}`),
          );
          if (!version) return;
          if (version.annotations?.['workers/tag'] === STUB_TAG) return;
        }
        const { namespaces, workflows } = await lists();
        const settings = await read(`read settings ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/settings`));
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
        await record({ versions: { [name]: versions } });
        await cut(`swap in stub ${name}`, () => api.upload(`/accounts/${a}/workers/scripts/${name}`, stubUpload(source)));
      });

    // Ingress and background units first, then swaps, each list from a rotating start.
    for (const list of [units, swaps]) {
      const start = list.length ? (opts.offset ?? 0) % list.length : 0;
      for (let i = 0; i < list.length; i++) await list[(start + i) % list.length]();
    }
  } catch (error) {
    if (error instanceof RestoreUnavailable) aborted = true;
    else if (error instanceof BudgetSpent) unfinished = true;
    else throw error;
  }

  return { saved, actions, errors, unfinished, aborted };
}
