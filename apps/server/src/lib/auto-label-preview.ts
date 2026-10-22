import type { LabelPreviewJob, PreviewStoreAction } from './auto-label-preview-store';
import { classifyAutoLabels, applyAutoLabels } from './auto-label-classifier';
import type { MailManager } from './driver/types';
export { getLabelStateClient as getLabelPreviewClient } from './label-corrections';

export function publicLabelPreview(job: LabelPreviewJob | null) {
  if (!job) return null;
  return {
    id: job.id,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    rules: job.rules,
    items: job.items,
    approved: job.approved,
    running: job.claim ? { threadId: job.claim.threadId, until: job.claim.until } : null,
  };
}

export async function processLabelPreview(
  action: Extract<PreviewStoreAction, { type: 'claim' }>,
  store: (action: PreviewStoreAction) => Promise<LabelPreviewJob | null>,
  driver: MailManager,
) {
  const job = await store(action);
  if (!job?.claim) throw new Error('Could not claim this item. Reload the preview.');
  const token = job.claim.token;
  const scope = {
    ownerId: action.ownerId,
    connectionId: action.connectionId,
    jobId: job.id,
    token,
  };
  const item = job.items.find((item) => item.threadId === action.threadId)!;
  let result: Extract<PreviewStoreAction, { type: 'finish' }>['result'];
  try {
    if (job.approved) {
      await applyAutoLabels(
        action.connectionId,
        item.threadId,
        job.rules,
        (item.labels ?? []).map((name) => ({ name })),
        { mode: 'reviewed', ownerId: action.ownerId, jobId: job.id, token },
      );
      result = {};
    } else {
      const thread = await driver.get(item.threadId);
      const latest = thread.latest ?? thread.messages.at(-1);
      if (!latest) throw new Error('This thread has no message to preview.');
      await store({ ...scope, type: 'check' });
      const labels = await classifyAutoLabels(job.rules, thread, undefined, action.ownerId);
      result = {
        subject: latest.subject.slice(0, 300),
        sender: latest.sender.email.slice(0, 300),
        excerpt: (latest.body ?? '').slice(0, 500),
        labels: labels.map((label) => label.name),
      };
    }
  } catch (error) {
    result = {
      error: error instanceof Error ? error.message.slice(0, 500) : 'This item failed. Retry it.',
    };
  }
  return publicLabelPreview(await store({ ...scope, type: 'finish', result }));
}
