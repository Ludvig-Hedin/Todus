import { getScopedTRPCClient } from '@/providers/query-provider';
import { parseThreadIdentity } from '@zero/shared';
import { LABELS, FOLDERS } from '@/lib/utils';

export type ThreadDestination = 'inbox' | 'archive' | 'spam' | 'bin' | 'snoozed' | null;
export type FolderLocation = 'inbox' | 'archive' | 'spam' | 'sent' | 'bin' | string;

export interface MoveThreadOptions {
  threadIds: string[];
  currentFolder: FolderLocation;
  destination: ThreadDestination;
  connectionId?: string | null;
}

export function isActionAvailable(folder: FolderLocation, action: ThreadDestination): boolean {
  if (!action) return false;

  const pattern = `${folder}_to_${action}`;

  switch (pattern) {
    // From inbox rules
    case `${FOLDERS.INBOX}_to_spam`:
      return true;
    case `${FOLDERS.INBOX}_to_archive`:
      return true;
    case `${FOLDERS.INBOX}_to_bin`:
      return true;

    // From archive rules
    case `${FOLDERS.ARCHIVE}_to_inbox`:
      return true;
    case `${FOLDERS.ARCHIVE}_to_bin`:
      return true;

    // From spam rules
    case `${FOLDERS.SPAM}_to_inbox`:
      return true;
    case `${FOLDERS.SPAM}_to_bin`:
      return true;

    default:
      return false;
  }
}

export function getAvailableActions(folder: FolderLocation): ThreadDestination[] {
  const allPossibleActions: ThreadDestination[] = ['inbox', 'archive', 'spam', 'bin', 'snoozed'];
  return allPossibleActions.filter((action) => isActionAvailable(folder, action));
}

/** Split before sending so provider IDs cannot cross account boundaries. */
export function groupThreadIds(threadIds: string[], fallbackConnectionId: string | null = null) {
  const groups = new Map<string | null, string[]>();
  for (const value of threadIds) {
    const identity = parseThreadIdentity(value);
    const connectionId = identity.connectionId ?? fallbackConnectionId;
    const group = groups.get(connectionId) ?? [];
    group.push(identity.threadId);
    groups.set(connectionId, group);
  }
  return groups;
}

export async function moveThreadsTo({
  threadIds,
  currentFolder,
  destination,
  connectionId = null,
}: MoveThreadOptions) {
  try {
    if (!threadIds.length) return;
    const isInInbox = currentFolder === FOLDERS.INBOX || !currentFolder;
    const isInSpam = currentFolder === FOLDERS.SPAM;
    const isInBin = currentFolder === FOLDERS.BIN;

    let addLabel = '';
    let removeLabel = '';

    switch (destination) {
      case 'inbox':
        addLabel = LABELS.INBOX;
        removeLabel = isInSpam ? LABELS.SPAM : isInBin ? LABELS.TRASH : '';
        break;
      case 'archive':
        addLabel = '';
        removeLabel = isInInbox
          ? LABELS.INBOX
          : isInSpam
            ? LABELS.SPAM
            : isInBin
              ? LABELS.TRASH
              : '';
        break;
      case 'spam':
        addLabel = LABELS.SPAM;
        removeLabel = isInInbox ? LABELS.INBOX : isInBin ? LABELS.TRASH : '';
        break;
      case 'snoozed':
        addLabel = LABELS.SNOOZED;
        removeLabel = isInInbox
          ? LABELS.INBOX
          : isInSpam
            ? LABELS.SPAM
            : isInBin
              ? LABELS.TRASH
              : '';
        break;
      case 'bin':
        addLabel = LABELS.TRASH;
        removeLabel = isInInbox ? LABELS.INBOX : isInSpam ? LABELS.SPAM : '';
        break;
      default:
        return;
    }

    if (!addLabel && !removeLabel) {
      console.warn('No labels to modify, skipping API call');
      return;
    }

    const results = await Promise.allSettled(
      [...groupThreadIds(threadIds, connectionId)].map(([accountId, ids]) =>
        getScopedTRPCClient(accountId).mail.modifyLabels.mutate({
          threadId: ids,
          addLabels: addLabel ? [addLabel] : [],
          removeLabels: removeLabel ? [removeLabel] : [],
        }),
      ),
    );
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return results.map((result) => (result.status === 'fulfilled' ? result.value : undefined));
  } catch (error) {
    console.error(`Error moving thread(s):`, error);
    throw error;
  }
}
