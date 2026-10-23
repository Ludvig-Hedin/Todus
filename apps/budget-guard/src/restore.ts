// Puts back what enforcement cut, from saved restore data. Used by scripts/restore.ts and tests.
// Idempotent: anything already back is skipped, so it can be run again after a partial failure.

import type { CloudflareApi, SavedState } from './actions';
import { STUB_TAG } from './stub';

export interface RestoreResult {
  restored: string[];
  skipped: string[];
  errors: string[];
}

export async function restoreAll(api: CloudflareApi, saved: SavedState): Promise<RestoreResult> {
  const a = api.accountId;
  const restored: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  const step = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      restored.push(what);
    } catch (error) {
      errors.push(`${what}: ${(error as Error).message}`);
    }
  };
  const safe = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      errors.push(`${what}: ${(error as Error).message}`);
      return undefined;
    }
  };

  // Real code first, then the ways in, so no request reaches the stub after the doors open.
  for (const [script, versions] of Object.entries(saved.versions)) {
    const current = await safe(`read deployment ${script}`, () =>
      api.call<any>('GET', `/accounts/${a}/workers/scripts/${script}/deployments`),
    );
    if (!current) continue;
    const live: any[] = current?.deployments?.[0]?.versions ?? [];
    if (live.length === 1) {
      const v = await safe(`read version ${script}`, () =>
        api.call<any>('GET', `/accounts/${a}/workers/scripts/${script}/versions/${live[0].version_id}`),
      );
      if (!v) continue;
      // Someone redeployed since the cut: keep the newer real code.
      if (v.annotations?.['workers/tag'] !== STUB_TAG) {
        skipped.push(`code ${script}`);
        continue;
      }
    }
    await step(`code ${script}`, () =>
      api.call('POST', `/accounts/${a}/workers/scripts/${script}/deployments`, {
        strategy: 'percentage',
        versions,
        annotations: { 'workers/message': 'Restored after budget guard enforcement' },
      }),
    );
  }

  if (saved.domains.length) {
    const attached = await safe('list custom domains', () => api.list<any>(`/accounts/${a}/workers/domains`));
    if (attached) {
      const have = new Set(attached.map((d) => `${d.hostname}>${d.service}`));
      for (const d of saved.domains) {
        if (have.has(`${d.hostname}>${d.service}`)) {
          skipped.push(`domain ${d.hostname}`);
          continue;
        }
        await step(`domain ${d.hostname} -> ${d.service}`, () => api.call('PUT', `/accounts/${a}/workers/domains`, d));
      }
    }
  }

  const routesByZone = new Map<string, any[] | undefined>();
  for (const r of saved.routes) {
    if (!routesByZone.has(r.zoneId)) {
      routesByZone.set(r.zoneId, await safe(`list routes ${r.zoneId}`, () => api.list<any>(`/zones/${r.zoneId}/workers/routes`)));
    }
    const existing = routesByZone.get(r.zoneId);
    if (!existing) continue;
    if (existing.some((x) => x.pattern === r.pattern)) {
      skipped.push(`route ${r.pattern}`);
      continue;
    }
    await step(`route ${r.pattern} -> ${r.script}`, () =>
      api.call('POST', `/zones/${r.zoneId}/workers/routes`, { pattern: r.pattern, script: r.script }),
    );
  }

  for (const [script, flags] of Object.entries(saved.subdomains)) {
    await step(`workers.dev ${script}`, () => api.call('POST', `/accounts/${a}/workers/scripts/${script}/subdomain`, flags));
  }
  for (const [script, crons] of Object.entries(saved.schedules)) {
    await step(`crons ${script}`, () =>
      api.call('PUT', `/accounts/${a}/workers/scripts/${script}/schedules`, crons.map((cron) => ({ cron }))),
    );
  }
  for (const [queueId, name] of Object.entries(saved.queues)) {
    const q = await safe(`read queue ${name}`, () => api.call<any>('GET', `/accounts/${a}/queues/${queueId}`));
    if (!q) continue;
    // A queue that was never paused (the pause can fail) needs nothing.
    if (!q.settings?.delivery_paused) {
      skipped.push(`queue ${name}`);
      continue;
    }
    await step(`queue ${name}`, () =>
      api.call('PATCH', `/accounts/${a}/queues/${queueId}`, { queue_name: name, settings: { ...q.settings, delivery_paused: false } }),
    );
  }
  return { restored, skipped, errors };
}
