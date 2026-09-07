import { modifyThreadLabelsInDB } from './server-utils';

/** Keep each reminder until its thread has returned. Failed writes retry on the next cron. */
export async function wakeSnoozedThreads(storage: KVNamespace) {
  let cursor: string | undefined;
  do {
    const page = await storage.list({ cursor, limit: 100 });
    for (const key of page.keys) {
      try {
        // Metadata from list can be stale after the user changes the wake time.
        const value = await storage.get(key.name);
        if (!value) continue;
        const wakeAt = Date.parse(value);
        if (!Number.isFinite(wakeAt) || wakeAt > Date.now()) continue;
        const separator = key.name.indexOf('__');
        if (separator < 1) continue;
        const threadId = key.name.slice(0, separator);
        const connectionId = key.name.slice(separator + 2);
        if (!connectionId) continue;
        await modifyThreadLabelsInDB(connectionId, threadId, ['INBOX'], ['SNOOZED']);
        // Do not delete a newly rescheduled reminder while the write was in flight.
        if ((await storage.get(key.name)) === value) await storage.delete(key.name);
      } catch (error) {
        console.error('[snooze] Failed to restore thread; reminder retained', key.name, error);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}
