import { parseThreadIdentity } from '@zero/shared';
import { TRPCError } from '@trpc/server';

const idProcedures = new Set(['mail.get', 'mail.delete']);
const idsProcedures = new Set([
  'mail.markAsRead',
  'mail.markAsUnread',
  'mail.markAsImportant',
  'mail.toggleStar',
  'mail.toggleImportant',
  'mail.bulkStar',
  'mail.bulkUnstar',
  'mail.bulkMarkImportant',
  'mail.bulkUnmarkImportant',
  'mail.bulkDelete',
  'mail.bulkArchive',
  'mail.bulkMute',
  'mail.snoozeThreads',
  'mail.unsnoozeThreads',
]);

/** Decode only thread fields. Message, draft, label and calendar IDs stay opaque. */
export function resolveMailRequestScope(path: string, rawInput: unknown, explicitScope?: string) {
  const scopes = new Set<string>(explicitScope ? [explicitScope] : []);
  let hasRawThreadId = false;
  const decode = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(decode);
    if (typeof value !== 'string') return value;
    try {
      const identity = parseThreadIdentity(value);
      if (identity.connectionId) scopes.add(identity.connectionId);
      else if (value) hasRawThreadId = true;
      return identity.threadId;
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid account-scoped thread ID.' });
    }
  };
  let input = rawInput;
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const record = rawInput as Record<string, unknown>;
    const copy = { ...record };
    for (const key of ['threadId', 'threadIds']) {
      if (key in copy) copy[key] = decode(copy[key]);
    }
    if (idProcedures.has(path) && 'id' in copy) copy.id = decode(copy.id);
    if (idsProcedures.has(path) && 'ids' in copy) copy.ids = decode(copy.ids);
    input = copy;
  }
  if (scopes.size > 1 || (scopes.size && hasRawThreadId && !explicitScope)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Each mail request must target one account.',
    });
  }
  return { input, connectionId: [...scopes][0] ?? null };
}
