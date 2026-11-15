// Inventory: every Worker on the account, what it is bound to, and whether it is protected by
// a CPU limit. Rebuilt once a day (and when missing). Read-only: it never changes anything.

import type { CloudflareApi } from './actions';
import { policyFor, type Priority } from './policy';

export interface WorkerInfo {
  name: string;
  priority: Priority;
  registered: boolean;
  kv: string[];
  d1: string[];
  r2: string[];
  doNamespaces: string[];
  queuesConsumed: string[];
  workflows: string[];
  ai: boolean;
  browser: boolean;
  vectorize: boolean;
  /** Per-invocation CPU limit of the deployed version, if any. */
  cpuLimitMs?: number;
  /** False when the newest uploaded version is not the deployed one (e.g. a leftover stub). */
  latestIsDeployed?: boolean;
}

export interface Inventory {
  builtAt: string;
  workers: Record<string, WorkerInfo>;
  /** Problems found while building; the inventory is still usable. */
  errors: string[];
  /**
   * Script names usage analytics reported that the account's script list did not contain when
   * this was built (Pages Functions, deleted Workers). They never trigger another early rebuild.
   */
  notScripts?: string[];
}

export const INVENTORY_MAX_AGE_MS = 24 * 3_600_000;
/** Shortest gap between early rebuilds caused by a Worker the inventory does not know yet. */
export const INVENTORY_MIN_REFRESH_MS = 3_600_000;

/**
 * Scripts that usage analytics shows doing work but the inventory has never seen. Until the
 * inventory knows a Worker it can be neither classified nor cut, so a new deployment would sit
 * outside the policy for up to a day.
 */
export function unknownScripts(inv: Inventory, seen: string[]): string[] {
  const skip = new Set(inv.notScripts ?? []);
  return [...new Set(seen)].filter((n) => n && !inv.workers[n] && !skip.has(n)).sort();
}

/** True when an early rebuild is due: an unknown Worker is active and the last build is old enough. */
export function needsEarlyRebuild(inv: Inventory, seen: string[], now: Date): boolean {
  return unknownScripts(inv, seen).length > 0 && now.getTime() - Date.parse(inv.builtAt) >= INVENTORY_MIN_REFRESH_MS;
}

/**
 * Re-applies the current policy to a cached inventory. Priorities live in code, so a deployed
 * policy change must apply at once, not at the next daily rebuild. No API calls.
 */
export function withCurrentPolicy(inv: Inventory): Inventory {
  const workers: Record<string, WorkerInfo> = {};
  for (const [name, w] of Object.entries(inv.workers)) {
    const p = policyFor(name);
    workers[name] = { ...w, priority: p.priority, registered: p.registered };
  }
  return { ...inv, workers };
}

export async function buildInventory(api: CloudflareApi, now: Date, seen: string[] = []): Promise<Inventory> {
  const a = api.accountId;
  const errors: string[] = [];
  const safe = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      errors.push(`${what}: ${(error as Error).message}`);
      return undefined;
    }
  };
  const scripts = (await api.list<any>(`/accounts/${a}/workers/scripts`)).map((s) => String(s.id));
  const namespaces = (await safe('durable objects', () => api.list<any>(`/accounts/${a}/workers/durable_objects/namespaces`))) ?? [];
  const workflows = (await safe('workflows', () => api.list<any>(`/accounts/${a}/workflows`))) ?? [];
  const queues = (await safe('queues', () => api.list<any>(`/accounts/${a}/queues`))) ?? [];

  const workers: Record<string, WorkerInfo> = {};
  for (const name of scripts) {
    const policy = policyFor(name);
    const info: WorkerInfo = {
      name,
      priority: policy.priority,
      registered: policy.registered,
      kv: [],
      d1: [],
      r2: [],
      doNamespaces: namespaces.filter((n) => n.script === name).map((n) => String(n.id)),
      queuesConsumed: queues
        .filter((q) => (q.consumers ?? []).some((c: any) => (c.script ?? c.service) === name))
        .map((q) => String(q.queue_id)),
      workflows: workflows.filter((w) => w.script_name === name).map((w) => String(w.name)),
      ai: false,
      browser: false,
      vectorize: false,
    };
    const dep = await safe(`deployment ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/deployments`));
    const live = dep?.deployments?.[0]?.versions?.[0]?.version_id;
    if (live) {
      const v = await safe(`version ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/versions/${live}`));
      for (const b of v?.resources?.bindings ?? []) {
        if (b.type === 'kv_namespace' && b.namespace_id) info.kv.push(String(b.namespace_id));
        if (b.type === 'd1') info.d1.push(String(b.database_id ?? b.id));
        if (b.type === 'r2_bucket' && b.bucket_name) info.r2.push(String(b.bucket_name));
        if (b.type === 'ai') info.ai = true;
        if (b.type === 'browser' || b.type === 'browser_rendering') info.browser = true;
        if (b.type === 'vectorize') info.vectorize = true;
        if (b.type === 'workflow' && b.workflow_name && !info.workflows.includes(b.workflow_name)) info.workflows.push(String(b.workflow_name));
      }
      const cpu = Number(v?.resources?.script_runtime?.limits?.cpu_ms ?? v?.resources?.limits?.cpu_ms);
      if (Number.isFinite(cpu) && cpu > 0) info.cpuLimitMs = cpu;
      const latest = await safe(`versions ${name}`, () => api.call<any>('GET', `/accounts/${a}/workers/scripts/${name}/versions?per_page=1`));
      const latestId = latest?.items?.[0]?.id;
      if (latestId) info.latestIsDeployed = latestId === live;
    }
    workers[name] = info;
  }
  const notScripts = [...new Set(seen)].filter((n) => n && !workers[n]).sort();
  return { builtAt: now.toISOString(), workers, errors, ...(notScripts.length ? { notScripts } : {}) };
}

export interface InventoryFindings {
  unregistered: string[];
  noCpuLimit: string[];
  settingsLocked: string[];
}

export function inventoryFindings(inv: Inventory): InventoryFindings {
  const all = Object.values(inv.workers);
  return {
    unregistered: all.filter((w) => !w.registered).map((w) => w.name).sort(),
    noCpuLimit: all.filter((w) => w.priority < 4 && !w.cpuLimitMs).map((w) => w.name).sort(),
    settingsLocked: all.filter((w) => w.latestIsDeployed === false).map((w) => w.name).sort(),
  };
}
