/** Concurrent tabs and reloads use the same operation for the same saved draft. */
export async function getSendAttemptId(ownerId: string, connectionId: string, draftId: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([ownerId, connectionId, draftId]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
