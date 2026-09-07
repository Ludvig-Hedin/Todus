import { autoLabelRuleSchema } from './auto-label-rules';
import type { MailManager } from './driver/types';
import { createClient } from 'dormroom';
import { env } from '../env';

export type LabelMutationInput = {
  ownerId: string;
  connectionId: string;
  threadId: string;
} & (
  | { mode: 'manual'; addLabels: string[]; removeLabels: string[] }
  | { mode: 'automatic'; names: string[] }
  | { mode: 'reviewed'; names: string[]; jobId: string; token: string }
);

class LabelRequestContext implements ExecutionContext {
  props: unknown;
  async waitUntil(promise: Promise<unknown>) {
    await promise.catch((error) => console.error('Label RPC failed', error));
  }
  passThroughOnException() {}
}

/** Labels and preview claims use the same fixed account instance, outside mail shards. */
export async function getLabelStateClient(
  connectionId: string,
  ctx: ExecutionContext = new LabelRequestContext(),
) {
  const client = createClient({
    doNamespace: env.ZERO_DRIVER,
    configs: [{ name: `connection:${connectionId}:label-preview:v1` }],
    ctx,
  });
  await client.stub.setName(connectionId);
  return client.stub;
}
const localLabels = new Set(['SNOOZED', 'MUTE']);
const correctionKey = (threadId: string, labelId: string) =>
  `label-correction:${encodeURIComponent(threadId)}:${encodeURIComponent(labelId)}`;

/** The caller serializes this complete operation per thread, including provider I/O. */
export async function mutateLabelsWithCorrections(
  storage: DurableObjectStorage,
  input: LabelMutationInput,
  driver: MailManager,
  guard: () => Promise<void>,
  refresh: (localAdd: string[], localRemove: string[]) => Promise<void>,
) {
  let labels = await driver.getUserLabels();
  const resolve = async (value: string, create: boolean) => {
    const match = () => {
      const byName = () => labels.find((label) => label.name.toLowerCase() === value.toLowerCase());
      if (input.mode !== 'manual') return byName();
      const byId = labels.find((label) => label.id === value);
      return byId ?? (value.startsWith('Label_') ? undefined : byName());
    };
    let label = match();
    if (!label && create && (input.mode !== 'manual' || !value.startsWith('Label_'))) {
      const name = autoLabelRuleSchema.shape.name.parse(value);
      await guard();
      try {
        await driver.createLabel({ name });
      } catch (error) {
        if (
          !error ||
          typeof error !== 'object' ||
          !('code' in error) ||
          String(error.code) !== '409'
        )
          throw error;
      }
      labels = await driver.getUserLabels();
      label = match();
    }
    if (!label)
      throw new Error('A selected Gmail label no longer exists. Refresh labels and retry.');
    if (input.mode !== 'manual' && label.type !== 'user')
      throw new Error('Automatic labeling can only add custom labels.');
    return label;
  };
  const add: Awaited<ReturnType<MailManager['getUserLabels']>> = [];
  const remove: Awaited<ReturnType<MailManager['getUserLabels']>> = [];
  const localAdd =
    input.mode === 'manual' ? input.addLabels.filter((id) => localLabels.has(id)) : [];
  const localRemove =
    input.mode === 'manual' ? input.removeLabels.filter((id) => localLabels.has(id)) : [];
  const requestedAdd =
    input.mode === 'manual'
      ? input.addLabels
      : input.names.map((name) => autoLabelRuleSchema.shape.name.parse(name));
  if (input.mode === 'manual') {
    for (const value of [...new Set(input.removeLabels)].filter((id) => !localLabels.has(id)))
      remove.push(await resolve(value, false));
  }
  for (const value of [...new Set(requestedAdd)].filter((id) => !localLabels.has(id)))
    add.push(await resolve(value, true));
  if (add.some((label) => remove.some((removed) => removed.id === label.id))) {
    throw new Error('The same label cannot be added and removed in one action.');
  }
  let addIds = add.map((label) => label.id);
  const removeIds = remove.map((label) => label.id);
  if (input.mode === 'automatic' && addIds.length) {
    const keys = addIds.map((id) => correctionKey(input.threadId, id));
    const rejected = await storage.get<boolean>(keys);
    addIds = addIds.filter((id) => !rejected.get(correctionKey(input.threadId, id)));
  }
  if (!addIds.length && !removeIds.length && !localAdd.length && !localRemove.length)
    return { applied: false, added: 0 };
  await guard();
  if (addIds.length || removeIds.length)
    await driver.modifyLabels([input.threadId], { addLabels: addIds, removeLabels: removeIds });
  let preferenceError: unknown;
  if (input.mode === 'manual') {
    try {
      await storage.transaction(async (txn) => {
        for (const label of remove.filter((label) => label.type === 'user'))
          await txn.put(correctionKey(input.threadId, label.id), true);
        for (const label of add.filter((label) => label.type === 'user'))
          await txn.delete(correctionKey(input.threadId, label.id));
      });
    } catch (error) {
      preferenceError = error;
    }
  }
  let refreshError: unknown;
  try {
    await refresh(localAdd, localRemove);
  } catch (error) {
    refreshError = error;
  }
  if (preferenceError || refreshError) {
    throw new Error(
      preferenceError
        ? 'Gmail labels changed, but the manual correction could not be saved. Retry this action before relying on auto labeling.'
        : 'Gmail labels changed, but the local view could not be refreshed. Retry this action.',
    );
  }
  return { applied: true, added: addIds.length };
}
