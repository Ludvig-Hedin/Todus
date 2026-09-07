import {
  getZeroDB,
  getZeroAgent,
  findLegacyConnections,
  isMissingConnectionColorError,
} from './server-utils';
import { TRPCError } from '@trpc/server';

export const isSystemMailLabel = (label: string) =>
  /^(?:INBOX|SENT|DRAFT|TRASH|SPAM|UNREAD|STARRED|IMPORTANT|SNOOZED|MUTE|CATEGORY_.*)$/.test(label);

/** Gmail custom IDs belong to one account. Cross-account filters match exact label names. */
export async function resolveMailLabelFilter(
  userId: string,
  targetId: string,
  sourceId: string | undefined,
  labels: string[],
): Promise<string[] | null> {
  if (!sourceId || labels.every(isSystemMailLabel)) return labels;
  const db = await getZeroDB(userId);
  const accounts = await db.findManyConnections().catch(async (error) => {
    if (!isMissingConnectionColorError(error)) throw error;
    return findLegacyConnections(userId);
  });
  const source = accounts.find((account) => account.id === sourceId);
  const target = accounts.find((account) => account.id === targetId);
  if (!source || !target)
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'The label account is unavailable. Choose the filter again.',
    });
  if (source.providerId !== 'google' || target.providerId !== 'google') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Cross-account custom label filters require Gmail accounts.',
    });
  }
  const sourceDriver = await getZeroAgent(sourceId);
  const sourceLabels = await sourceDriver.stub.getUserLabels();
  const targetLabels =
    sourceId === targetId
      ? sourceLabels
      : await (await getZeroAgent(targetId)).stub.getUserLabels();
  const sourceNames = labels.map((label) => {
    if (isSystemMailLabel(label)) return { system: true, name: label };
    const original =
      sourceLabels.find((candidate) => candidate.id === label) ??
      (!label.startsWith('Label_')
        ? sourceLabels.find((candidate) => candidate.name === label)
        : undefined);
    if (!original)
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'A selected label no longer exists. Choose the filter again.',
      });
    return { system: false, name: original.name };
  });
  const resolved: string[] = [];
  for (const label of sourceNames) {
    if (label.system) {
      resolved.push(label.name);
      continue;
    }
    const match = targetLabels.find((candidate) => candidate.name === label.name);
    if (!match) return null;
    resolved.push(match.id);
  }
  return resolved;
}
