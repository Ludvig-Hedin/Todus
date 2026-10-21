import {
  aggregateShardDataEffect,
  getZeroAgent,
  getZeroSocketAgent,
  sendDoState,
} from './server-utils';
import { OutgoingMessageType } from '../routes/agent/types';
import type { InsertThread } from '../routes/agent/db';
import { GoogleMailManager } from './driver/google';
import type { gmail_v1 } from '@googleapis/gmail';
import type { MailManager } from './driver/types';
import { FOLDER_NAMES } from './utils';
import { hasHttpStatus } from './driver/utils';
import type { ZeroEnv } from '../env';
import { Effect } from 'effect';

type Recovery = {
  prefix: string;
  baseline: string;
  phase: 'provider' | 'cached' | 'cleanup';
  pageToken?: string;
  after?: string;
};
const RECOVERY_KEY = 'gmail-recovery';
const CURSOR_KEY = 'gmail-cursor';

function hasCode(error: unknown, code: string) {
  // HTTP statuses: gaxios leaves `.code` unset and StandardizedError wraps the original,
  // so an expired cursor or a deleted thread (404) was never recognised.
  if (/^\d{3}$/.test(code)) return hasHttpStatus(error, Number(code));
  return !!error && typeof error === 'object' && 'code' in error && String(error.code) === code;
}

async function forEachThread(ids: string[], action: (id: string) => Promise<void>) {
  let index = 0;
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(4, ids.length) }, async () => {
      while (index < ids.length) await action(ids[index++]);
    }),
  );
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

/** Apply only provider reads. Replaying a page cannot send mail or replay historical label edits. */
export async function refreshThread(
  connectionId: string,
  id: string,
  driver: Pick<MailManager, 'get'>,
  env: ZeroEnv,
) {
  let snapshot;
  try {
    snapshot = await driver.get(id);
  } catch (error) {
    if (!hasCode(error, '404')) throw error;
    await Promise.all([
      Effect.runPromise(
        aggregateShardDataEffect(
          connectionId,
          (shard) => Effect.tryPromise(() => shard.stub.deleteThread(id)),
          () => undefined,
        ),
      ),
      env.THREADS_BUCKET.delete(`${connectionId}/${id}.json`),
    ]);
    return;
  }
  const latest = snapshot.latest ?? snapshot.messages.at(-1);
  if (!latest) throw new Error(`Gmail returned no message for thread ${id}. Retry sync.`);
  const receivedOn = new Date(latest.receivedOn);
  if (!Number.isFinite(receivedOn.getTime())) throw new Error(`Thread ${id} has an invalid date.`);
  const row: InsertThread = {
    id,
    threadId: id,
    providerId: 'google',
    latestSender: latest.sender,
    latestReceivedOn: receivedOn.toISOString(),
    latestSubject: latest.subject,
  };
  const labelIds = snapshot.labels.map((label) => label.id);
  await env.THREADS_BUCKET.put(`${connectionId}/${id}.json`, JSON.stringify(snapshot), {
    customMetadata: { threadId: id },
  });
  const found = await Effect.runPromise(
    aggregateShardDataEffect(
      connectionId,
      (shard) =>
        Effect.tryPromise(() => shard.stub.applyProviderThreadSnapshot(row, labelIds, true)),
      (results) => results.some(Boolean),
    ),
  );
  if (!found) {
    const agent = await getZeroAgent(connectionId);
    await agent.stub.applyProviderThreadSnapshot(row, labelIds, false);
  }
}

export async function refreshState(connectionId: string, threadIds: string[]) {
  const agent = await getZeroSocketAgent(connectionId);
  await agent.invalidateDoStateCache();
  await sendDoState(connectionId);
  for (const threadId of new Set(threadIds)) {
    await agent.broadcastChatMessage({
      type: OutgoingMessageType.Mail_Get,
      connectionId,
      threadId,
    });
  }
  for (const folder of new Set([...FOLDER_NAMES, 'archive', 'all', ''])) {
    await agent.broadcastChatMessage({ type: OutgoingMessageType.Mail_List, connectionId, folder });
  }
}

async function cachedIds(connectionId: string, after?: string) {
  const pages = await Effect.runPromise(
    aggregateShardDataEffect(
      connectionId,
      (shard) => Effect.tryPromise(() => shard.stub.listThreadIdsForSync(after)),
      (results) => [...new Set(results.flat())].sort().slice(0, 100),
    ),
  );
  return pages;
}

/** One recovery page per queue item keeps large mailboxes resumable without dropping their cache. */
export async function syncGmailHistory({
  connectionId,
  driver,
  env,
  storage,
  enqueue,
}: {
  connectionId: string;
  driver: GoogleMailManager;
  env: ZeroEnv;
  storage: DurableObjectStorage;
  enqueue: () => Promise<void>;
}): Promise<{ newThreads: string[]; recovering: boolean }> {
  const checkpoint = async (historyId: string) => {
    await env.gmail_history_id.put(connectionId, historyId);
    await storage.put(CURSOR_KEY, historyId);
  };
  let recovery = await storage.get<Recovery>(RECOVERY_KEY);
  const cursor =
    (await storage.get<string>(CURSOR_KEY)) ?? (await env.gmail_history_id.get(connectionId));
  if (!recovery && cursor) {
    let result: { history: gmail_v1.Schema$History[]; historyId: string } | undefined;
    try {
      result = await driver.listHistory<gmail_v1.Schema$History>(cursor);
    } catch (error) {
      if (!hasCode(error, '404') && !hasCode(error, 'HISTORY_TOO_LARGE')) throw error;
      // An expired checkpoint requires a current snapshot, not a cursor jump.
    }
    if (result) {
      const affected = new Set<string>();
      const newThreads = new Set<string>();
      for (const history of result.history) {
        for (const message of history.messages ?? [])
          if (message.threadId) affected.add(message.threadId);
        for (const change of history.messagesAdded ?? []) {
          if (!change.message?.threadId) continue;
          affected.add(change.message.threadId);
          if (!change.message.labelIds?.includes('DRAFT')) newThreads.add(change.message.threadId);
        }
        for (const change of [
          ...(history.messagesDeleted ?? []),
          ...(history.labelsAdded ?? []),
          ...(history.labelsRemoved ?? []),
        ])
          if (change.message?.threadId) affected.add(change.message.threadId);
      }
      await forEachThread([...affected], (id) => refreshThread(connectionId, id, driver, env));
      await refreshState(connectionId, [...affected]);
      await checkpoint(result.historyId);
      return { newThreads: [...newThreads], recovering: false };
    }
  }
  if (!recovery) {
    recovery = {
      prefix: `gmail-recovery:${crypto.randomUUID()}:`,
      baseline: await driver.getSyncHistoryId(),
      phase: 'provider',
    };
    await storage.put(RECOVERY_KEY, recovery);
  }

  if (recovery.phase === 'provider') {
    const page = await driver.listSyncThreads(recovery.pageToken);
    if (page.nextPageToken && page.nextPageToken === recovery.pageToken) {
      throw new Error('Gmail repeated a full-sync page token. Retry sync.');
    }
    await forEachThread(page.ids, async (id) => {
      await refreshThread(connectionId, id, driver, env);
      await storage.put(`${recovery!.prefix}seen:${id}`, true);
    });
    recovery = page.nextPageToken
      ? { ...recovery, pageToken: page.nextPageToken }
      : { ...recovery, phase: 'cached', pageToken: undefined };
    await storage.put(RECOVERY_KEY, recovery);
    await refreshState(connectionId, page.ids);
    await enqueue();
    return { newThreads: [], recovering: true };
  }

  if (recovery.phase === 'cached') {
    const ids = await cachedIds(connectionId, recovery.after);
    const seen = ids.length
      ? await storage.get<boolean>(ids.map((id) => `${recovery!.prefix}seen:${id}`))
      : new Map<string, boolean>();
    await forEachThread(
      ids.filter((id) => !seen.has(`${recovery!.prefix}seen:${id}`)),
      (id) => refreshThread(connectionId, id, driver, env),
    );
    recovery = ids.length ? { ...recovery, after: ids.at(-1) } : { ...recovery, phase: 'cleanup' };
    await storage.put(RECOVERY_KEY, recovery);
    await refreshState(connectionId, ids);
    await enqueue();
    return { newThreads: [], recovering: true };
  }

  const seen = await storage.list({ prefix: recovery.prefix, limit: 100 });
  if (seen.size) {
    await storage.delete([...seen.keys()]);
    await enqueue();
    return { newThreads: [], recovering: true };
  }
  // Keep recovery progress if either write or enqueue fails. Retrying this final step is safe.
  await checkpoint(recovery.baseline);
  await enqueue();
  await storage.delete(RECOVERY_KEY);
  return { newThreads: [], recovering: true };
}
