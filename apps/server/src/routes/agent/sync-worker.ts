import { connection as connectionSchema } from '../../db/schema';
import { connectionToDriver } from '../../lib/server-utils';
import { withRetry } from '../../lib/gmail-rate-limit';
import { DurableObject } from 'cloudflare:workers';
import type { ParsedMessage } from '../../types';
import type { ZeroEnv } from '../../env';
import { Effect } from 'effect';

export class ThreadSyncWorker extends DurableObject<ZeroEnv> {
  constructor(state: DurableObjectState, env: ZeroEnv) {
    super(state, env);
  }

  private getThreadKey(connectionId: string, threadId: string) {
    return `${connectionId}/${threadId}.json`;
  }

  public async syncThread(
    connection: typeof connectionSchema.$inferSelect,
    threadId: string,
  ): Promise<ParsedMessage | undefined> {
    const driver = connectionToDriver(connection);
    if (!driver) throw new Error('No driver available');

    const thread = await Effect.runPromise(
      withRetry(Effect.tryPromise(() => driver.get(threadId))),
    );

    await this.env.THREADS_BUCKET.put(
      this.getThreadKey(connection.id, threadId),
      JSON.stringify(thread),
      {
        customMetadata: {
          threadId,
        },
      },
    );

    return thread.latest;
  }

  /**
   * Same fetch as `syncThread`, but also returns the thread-wide label set (union of
   * every message's labels). Callers use it to replace stored labels, so read, archive
   * and trash changes made in Gmail reach the app instead of only ever adding labels.
   */
  public async syncThreadSnapshot(
    connection: typeof connectionSchema.$inferSelect,
    threadId: string,
  ): Promise<{ latest: ParsedMessage | undefined; labelIds: string[] }> {
    const driver = connectionToDriver(connection);
    if (!driver) throw new Error('No driver available');

    const thread = await Effect.runPromise(
      withRetry(Effect.tryPromise(() => driver.get(threadId))),
    );

    await this.env.THREADS_BUCKET.put(
      this.getThreadKey(connection.id, threadId),
      JSON.stringify(thread),
      {
        customMetadata: {
          threadId,
        },
      },
    );

    return { latest: thread.latest, labelIds: thread.labels.map((label) => label.id) };
  }
}
