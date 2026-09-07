const PREFIX = 'todus-thread:';

/** UI identity only. Persist the provider thread ID, not this composite, in domain records. */
export function qualifyThreadId(connectionId: string, threadId: string): string {
  if (!connectionId || !threadId) throw new Error('A thread needs an account and an ID.');
  return `${PREFIX}${encodeURIComponent(connectionId)}:${encodeURIComponent(threadId)}`;
}

export function parseThreadIdentity(value: string): {
  connectionId: string | null;
  threadId: string;
} {
  if (!value.startsWith(PREFIX)) return { connectionId: null, threadId: value };
  const rest = value.slice(PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator < 1) throw new Error('Invalid account-scoped thread ID.');
  const connectionId = decodeURIComponent(rest.slice(0, separator));
  const threadId = decodeURIComponent(rest.slice(separator + 1));
  if (!connectionId || !threadId) throw new Error('Invalid account-scoped thread ID.');
  return { connectionId, threadId };
}
