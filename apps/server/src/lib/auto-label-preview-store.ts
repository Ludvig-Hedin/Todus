import { autoLabelRulesSchema, type AutoLabelRule } from './auto-label-rules';

export type PreviewItem = {
  threadId: string;
  status:
    | 'pending'
    | 'previewing'
    | 'ready'
    | 'preview_error'
    | 'queued'
    | 'applying'
    | 'applied'
    | 'apply_error';
  subject?: string;
  sender?: string;
  excerpt?: string;
  labels?: string[];
  error?: string;
};
export type LabelPreviewJob = {
  id: string;
  ownerId: string;
  connectionId: string;
  createdAt: number;
  expiresAt: number;
  rules: AutoLabelRule[];
  items: PreviewItem[];
  approved: boolean;
  claim?: { token: string; threadId: string; until: number };
};
type Scope = { ownerId: string; connectionId: string };
export type PreviewStoreAction = Scope &
  (
    | { type: 'get' }
    | { type: 'create'; rules: AutoLabelRule[]; threadIds: string[] }
    | { type: 'approve'; jobId: string; threadIds: string[] }
    | { type: 'claim'; jobId: string; threadId: string; retry: boolean }
    | { type: 'check'; jobId: string; token: string }
    | {
        type: 'finish';
        jobId: string;
        token: string;
        result: Partial<Pick<PreviewItem, 'subject' | 'sender' | 'excerpt' | 'labels' | 'error'>>;
      }
  );

/** One bounded reviewed batch per account. The browser drives each external operation. */
export class AutoLabelPreviewStore {
  constructor(private storage: DurableObjectStorage) {}

  async act(action: PreviewStoreAction): Promise<LabelPreviewJob | null> {
    return this.storage.transaction(async (txn) => {
      const previousCount = (await txn.get<number>('auto-label-preview:count')) ?? 0;
      if (!Number.isInteger(previousCount) || previousCount < 0 || previousCount > 32)
        throw new Error('The preview record is invalid.');
      const parts: string[] = [];
      for (let index = 0; index < previousCount; index++) {
        const part = await txn.get<string>(`auto-label-preview:part:${index}`);
        if (part === undefined) throw new Error('The preview record is incomplete.');
        parts.push(part);
      }
      let job: LabelPreviewJob | undefined = previousCount ? JSON.parse(parts.join('')) : undefined;
      const now = Date.now();
      if (job && (job.ownerId !== action.ownerId || job.connectionId !== action.connectionId)) {
        throw new Error('This preview belongs to a different account.');
      }
      if (action.type === 'get') return job ?? null;
      if (action.type === 'create') {
        if (job?.claim && job.claim.until > now)
          throw new Error('An item is still running. Wait before starting a new batch.');
        if (
          !action.threadIds.length ||
          action.threadIds.length > 20 ||
          action.threadIds.some((id) => id.length > 128 || !/^[a-f0-9]+$/i.test(id))
        )
          throw new Error('Choose between 1 and 20 Gmail threads.');
        job = {
          id: crypto.randomUUID(),
          ownerId: action.ownerId,
          connectionId: action.connectionId,
          createdAt: now,
          expiresAt: now + 86400000,
          rules: autoLabelRulesSchema.parse(action.rules),
          approved: false,
          items: [...new Set(action.threadIds)].map((threadId) => ({
            threadId,
            status: 'pending',
          })),
        };
      } else {
        if (!job || job.id !== action.jobId)
          throw new Error('This batch was replaced. Reload the preview.');
        if (job.expiresAt <= now)
          throw new Error('This preview expired. Start a new preview before applying labels.');
        if (action.type === 'approve') {
          if (job.approved || job.claim)
            throw new Error(
              'This batch cannot be approved while work is running or already approved.',
            );
          const ids = new Set(action.threadIds);
          if (
            !ids.size ||
            [...ids].some(
              (id) =>
                !job!.items.some(
                  (item) => item.threadId === id && item.status === 'ready' && item.labels?.length,
                ),
            )
          )
            throw new Error('Choose only previewed threads with matching labels.');
          job.approved = true;
          job.items = job.items.map((item) =>
            ids.has(item.threadId) ? { ...item, status: 'queued' } : item,
          );
        } else if (action.type === 'claim') {
          if (job.claim && job.claim.until > now)
            throw new Error('An item is still running. Wait and reload its status.');
          if (job.claim && !action.retry)
            throw new Error('An earlier request was interrupted. Retry it explicitly.');
          if (job.claim && job.claim.threadId !== action.threadId)
            throw new Error('Retry the interrupted item first.');
          const item = job.items.find((item) => item.threadId === action.threadId);
          if (!item) throw new Error('The thread is not in this batch.');
          const allowed = job.approved
            ? ['queued', ...(action.retry ? ['apply_error', 'applying'] : [])]
            : ['pending', ...(action.retry ? ['preview_error', 'previewing'] : [])];
          if (!allowed.includes(item.status))
            throw new Error('This item is not ready for that action.');
          item.status = job.approved ? 'applying' : 'previewing';
          delete item.error;
          job.claim = { token: crypto.randomUUID(), threadId: item.threadId, until: now + 120000 };
        } else {
          if (!job.claim || job.claim.token !== action.token || job.claim.until <= now)
            throw new Error(
              'This request expired. Reload the batch and retry the interrupted item.',
            );
          if (action.type === 'check') job.claim.until = now + 120000;
          else {
            const item = job.items.find((item) => item.threadId === job!.claim!.threadId)!;
            Object.assign(item, action.result);
            item.status = action.result.error
              ? job.approved
                ? 'apply_error'
                : 'preview_error'
              : job.approved
                ? 'applied'
                : 'ready';
            delete job.claim;
          }
        }
      }
      // Each string part stays below the storage value limit, including UTF-8 expansion.
      const serialized = JSON.stringify(job);
      const nextCount = Math.ceil(serialized.length / 16000);
      if (nextCount > 32) throw new Error('This preview is too large. Use fewer rules or threads.');
      for (let index = 0; index < nextCount; index++) {
        await txn.put(
          `auto-label-preview:part:${index}`,
          serialized.slice(index * 16000, (index + 1) * 16000),
        );
      }
      for (let index = nextCount; index < previousCount; index++)
        await txn.delete(`auto-label-preview:part:${index}`);
      await txn.put('auto-label-preview:count', nextCount);
      return job;
    });
  }
}
