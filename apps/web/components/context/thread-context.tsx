import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '../ui/context-menu';
import {
  Archive,
  ArchiveX,
  ExternalLink,
  Forward,
  Inbox,
  MailOpen,
  Reply,
  ReplyAll,
  Star,
  StarOff,
  Tag,
  Plus,
  Trash,
  FolderIcon,
} from 'lucide-react';
import {
  getAccountQueryClient,
  getScopedTRPCClient,
  useConnectionScope,
  useMailListQueryClient,
  useTRPC,
} from '@/providers/query-provider';
import { useOptimisticThreadState } from '@/components/mail/optimistic-thread-state';
import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { useMemo, type ReactNode, useState, useCallback } from 'react';
import { useOptimisticActions } from '@/hooks/use-optimistic-actions';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { ExclamationCircle, Mail, Clock } from '../icons/icons';
import { LabelDialog } from '@/components/labels/label-dialog';
import { SnoozeDialog } from '@/components/mail/snooze-dialog';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ThreadDestination } from '@/lib/thread-actions';
import { parseThreadIdentity } from '@zero/shared';
import type { Label as LabelType } from '@/types';
import { useThread } from '@/hooks/use-threads';
import { useLabels } from '@/hooks/use-labels';
import { FOLDERS, LABELS } from '@/lib/utils';
import { useMail } from '../mail/use-mail';
import { Checkbox } from '../ui/checkbox';
import { m } from '@/paraglide/messages';
import { useParams } from 'react-router';
import { toast } from 'sonner';

interface EmailAction {
  id: string;
  label: string | ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  action: () => void;
  disabled?: boolean;
  condition?: () => boolean;
}

interface EmailContextMenuProps {
  children: ReactNode;
  threadId: string;
  isInbox?: boolean;
  isSpam?: boolean;
  isSent?: boolean;
  isBin?: boolean;
  refreshCallback?: () => void;
  isLoading?: boolean;
  isFetching?: boolean;
}

/**
 * Bookmarks a thread into a task folder — parity with the iOS/macOS
 * `AddToFolderSheet`, which lets a folder hold emails/events/docs alongside
 * its tasks. Writes through `folders.addItem`; the subject/sender are cached
 * as metadata because Gmail lives outside our DB and `listContents` renders
 * from that cache.
 */
const SaveToFolderList = ({
  threadId,
  bulkSelected,
}: {
  threadId: string;
  bulkSelected: string[];
}) => {
  const trpc = useTRPC();
  const connectionId = useConnectionScope();
  const listQueryClient = useMailListQueryClient();
  const { data: foldersData } = useQuery(trpc.folders.list.queryOptions());
  const { data: thread } = useThread(threadId);
  const addItem = useMutation(trpc.folders.addItem.mutationOptions());

  const folders = foldersData?.folders ?? [];
  const targetThreadIds = bulkSelected.length > 0 ? bulkSelected : [threadId];

  if (folders.length === 0) {
    return (
      <ContextMenuItem disabled className="font-normal">
        No folders yet
      </ContextMenuItem>
    );
  }

  const handleSave = async (folderId: string, folderName: string) => {
    const latest = thread?.latest;
    try {
      const results = await Promise.allSettled(
        targetThreadIds.map(async (id) => {
          const identity = parseThreadIdentity(id);
          const accountId = identity.connectionId ?? connectionId;
          if (!accountId) throw new Error('The email account is still loading. Please try again.');
          return addItem.mutateAsync({
            folderId,
            itemType: 'email',
            itemId: identity.threadId,
            metadata: {
              connectionId: accountId,
              ...(id === threadId && latest
                ? {
                    title: latest.subject ?? identity.threadId,
                    subtitle: latest.sender?.name || latest.sender?.email || null,
                  }
                : {}),
            },
          });
        }),
      );
      await Promise.all([
        listQueryClient.invalidateQueries(trpc.folders.listContents.queryFilter({ folderId })),
        listQueryClient.invalidateQueries(trpc.folders.summary.queryFilter()),
      ]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      toast.success(
        targetThreadIds.length === 1
          ? `Saved to ${folderName}`
          : `${targetThreadIds.length} threads saved to ${folderName}`,
      );
    } catch (error) {
      console.error('Failed to save thread to folder:', error);
      toast.error(error instanceof Error ? error.message : 'Could not save to that folder');
    }
  };

  return (
    <>
      {folders.map((folder) => (
        <ContextMenuItem
          key={folder.id}
          className="font-normal"
          onClick={() => void handleSave(folder.id, folder.name)}
        >
          <FolderIcon className="mr-2 h-4 w-4 opacity-60" />
          {folder.name}
        </ContextMenuItem>
      ))}
    </>
  );
};

const LabelsList = ({
  threadId,
  bulkSelected,
  onCreateLabel,
}: {
  threadId: string;
  bulkSelected: string[];
  onCreateLabel: () => void;
}) => {
  const { userLabels: labels } = useLabels();
  const connectionId = useConnectionScope();
  const { optimisticToggleLabel } = useOptimisticActions();
  const targetThreadIds = bulkSelected.length > 0 ? bulkSelected : [threadId];

  const { data: thread } = useThread(threadId);
  const rightClickedThreadOptimisticState = useOptimisticThreadState(threadId);

  const targetsMatchAccount = () => {
    try {
      const sourceAccount = parseThreadIdentity(threadId).connectionId ?? connectionId;
      return (
        !!sourceAccount &&
        targetThreadIds.every(
          (id) => (parseThreadIdentity(id).connectionId ?? connectionId) === sourceAccount,
        )
      );
    } catch {
      return false;
    }
  };
  if (!targetsMatchAccount()) {
    return (
      <ContextMenuItem disabled className="max-w-64 whitespace-normal font-normal">
        Select emails from this account only to use its labels.
      </ContextMenuItem>
    );
  }
  if (!labels || !thread) return null;

  const handleToggleLabel = (labelId: string) => {
    if (!labelId) return;
    if (!targetsMatchAccount()) {
      toast.error('Select emails from this account only to use its labels.');
      return;
    }

    // Determine current label state considering optimistic updates
    let hasLabel = thread!.labels?.some((l) => l.id === labelId) ?? false;

    if (rightClickedThreadOptimisticState.optimisticLabels) {
      if (rightClickedThreadOptimisticState.optimisticLabels.addedLabelIds.includes(labelId)) {
        hasLabel = true;
      } else if (
        rightClickedThreadOptimisticState.optimisticLabels.removedLabelIds.includes(labelId)
      ) {
        hasLabel = false;
      }
    }

    optimisticToggleLabel(targetThreadIds, labelId, !hasLabel);
  };

  // If no labels exist, show create label button
  if (!labels || labels.length === 0) {
    return (
      <ContextMenuItem onClick={onCreateLabel} className="font-normal">
        <Plus className="mr-2 h-4 w-4 opacity-60" />
        {m['common.mail.createNewLabel']()}
      </ContextMenuItem>
    );
  }

  return (
    <>
      {labels
        .filter((label) => label.id)
        .map((label) => {
          let isChecked = label.id
            ? (thread!.labels?.some((l) => l.id === label.id) ?? false)
            : false;

          if (rightClickedThreadOptimisticState.optimisticLabels) {
            if (
              rightClickedThreadOptimisticState.optimisticLabels.addedLabelIds.includes(label.id)
            ) {
              isChecked = true;
            } else if (
              rightClickedThreadOptimisticState.optimisticLabels.removedLabelIds.includes(label.id)
            ) {
              isChecked = false;
            }
          }

          return (
            <ContextMenuItem
              key={label.id}
              onClick={() => label.id && handleToggleLabel(label.id)}
              className="font-normal"
            >
              <div className="flex items-center">
                <Checkbox checked={isChecked} className="mr-2 h-4 w-4" />
                {label.name}
              </div>
            </ContextMenuItem>
          );
        })}
    </>
  );
};

export function ThreadContextMenu({
  children,
  threadId,
  isInbox = true,
  isSpam = false,
  isSent = false,
  isBin = false,
  isLoading = false,
  isFetching = false,
}: EmailContextMenuProps) {
  const { folder } = useParams<{ folder: string }>();
  const [mail, setMail] = useMail();
  const currentFolder = folder ?? '';
  const isArchiveFolder = currentFolder === FOLDERS.ARCHIVE;
  const isSnoozedFolder = currentFolder === FOLDERS.SNOOZED;
  const { requestNavigation } = useReplyNavigation();
  const [openThreadId] = useQueryState('threadId');
  const [, setReplyState] = useQueryStates({
    threadId: parseAsString,
    mode: parseAsString,
    activeReplyId: parseAsString,
    replyDraftId: parseAsString,
    draftId: parseAsString,
    isComposeOpen: parseAsString,
  });
  const { data: threadData } = useThread(threadId);
  const optimisticState = useOptimisticThreadState(threadId);
  const trpc = useTRPC();
  const connectionId = useConnectionScope();
  const listQueryClient = useMailListQueryClient();
  const { refetch: refetchLabels } = useLabels();
  const {
    optimisticMoveThreadsTo,
    optimisticToggleStar,
    optimisticToggleImportant,
    optimisticMarkAsRead,
    optimisticMarkAsUnread,
    // optimisticDeleteThreads,
    optimisticSnooze,
    optimisticUnsnooze,
  } = useOptimisticActions();
  const { mutateAsync: createLabel } = useMutation(trpc.labels.create.mutationOptions());

  const { isUnread, isStarred, isImportant } = useMemo(() => {
    const unread = threadData?.hasUnread ?? false;

    let starred;
    if (optimisticState.optimisticStarred !== null) {
      starred = optimisticState.optimisticStarred;
    } else {
      starred = threadData?.messages.some((message) =>
        message.tags?.some((tag) => tag.name.toLowerCase() === 'starred'),
      );
    }

    let important;
    if (optimisticState.optimisticImportant !== null) {
      important = optimisticState.optimisticImportant;
    } else {
      important = threadData?.messages.some((message) =>
        message.tags?.some((tag) => tag.name.toLowerCase() === 'important'),
      );
    }

    return { isUnread: unread, isStarred: starred, isImportant: important };
  }, [threadData, optimisticState.optimisticStarred, optimisticState.optimisticImportant]);

  const handleMove = (from: string, to: string) => () => {
    try {
      let targets = [];
      if (mail.bulkSelected.length) {
        targets = mail.bulkSelected;
      } else {
        targets = [threadId];
      }

      let destination: ThreadDestination = null;
      if (to === LABELS.INBOX) destination = FOLDERS.INBOX;
      else if (to === LABELS.SPAM) destination = FOLDERS.SPAM;
      else if (to === LABELS.TRASH) destination = FOLDERS.BIN;
      else if (from && !to) destination = FOLDERS.ARCHIVE;

      optimisticMoveThreadsTo(targets, currentFolder, destination);

      if (mail.bulkSelected.length) {
        setMail({ ...mail, bulkSelected: [] });
      }
    } catch (error) {
      console.error(`Error moving ${threadId ? 'email' : 'thread'}:`, error);
      toast.error(m['common.actions.failedToMove']());
    }
  };

  const handleFavorites = () => {
    const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];

    const newStarredState = !isStarred;

    optimisticToggleStar(targets, newStarredState);

    if (mail.bulkSelected.length) {
      setMail((prev) => ({ ...prev, bulkSelected: [] }));
    }
  };

  const handleToggleImportant = () => {
    const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];
    const newImportantState = !isImportant;

    // Use optimistic update with undo functionality
    optimisticToggleImportant(targets, newImportantState);

    // Clear bulk selection after action
    if (mail.bulkSelected.length) {
      setMail((prev) => ({ ...prev, bulkSelected: [] }));
    }
  };

  const handleReadUnread = () => {
    const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];
    const newReadState = isUnread; // If currently unread, mark as read (true)

    // Use optimistic update with undo functionality
    if (newReadState) {
      optimisticMarkAsRead(targets);
    } else if (!newReadState) {
      optimisticMarkAsUnread(targets);
    } else {
      toast.error('Failed to mark as read');
    }

    // Clear bulk selection after action
    if (mail.bulkSelected.length) {
      setMail((prev) => ({ ...prev, bulkSelected: [] }));
    }
  };

  const openReply = (mode: 'reply' | 'replyAll' | 'forward') => {
    const replyMessageId = threadData?.latest?.id;
    if (!replyMessageId) return;
    void requestNavigation(async () => {
      await setReplyState((current) => ({
        threadId,
        mode,
        activeReplyId: replyMessageId,
        replyDraftId: null,
        draftId: current.isComposeOpen ? current.draftId : null,
      }));
    });
  };

  const handleThreadReply = () => openReply('reply');
  const handleThreadReplyAll = () => openReply('replyAll');
  const handleThreadForward = () => openReply('forward');

  const handleOpenInNewTab = () => {
    window.open(`/mail/${folder ?? 'inbox'}?threadId=${encodeURIComponent(threadId)}`, '_blank');
  };

  const primaryActions: EmailAction[] = useMemo(
    () => [
      {
        id: 'open-in-new-tab',
        label: m['common.mail.openInNewTab'](),
        icon: <ExternalLink className="mr-2.5 h-4 w-4" />,
        action: handleOpenInNewTab,
        disabled: false,
      },
      {
        id: 'reply',
        label: m['common.mail.reply'](),
        icon: <Reply className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleThreadReply,
        disabled: false,
      },
      {
        id: 'reply-all',
        label: m['common.mail.replyAll'](),
        icon: <ReplyAll className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleThreadReplyAll,
        disabled: false,
      },
      {
        id: 'forward',
        label: m['common.mail.forward'](),
        icon: <Forward className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleThreadForward,
        disabled: false,
      },
    ],
    [m, handleThreadReply, handleThreadReplyAll, handleThreadForward],
  );

  const handleDelete = () => () => {
    const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];
    const deleteTargets = async () => {
      // Resolve every identity before the first irreversible request.
      const pinned = targets.map((id) => {
        const identity = parseThreadIdentity(id);
        const accountId = identity.connectionId ?? connectionId;
        if (!accountId || !identity.threadId) throw new Error('The email account is unavailable.');
        return { id, accountId, rawId: identity.threadId, client: getScopedTRPCClient(accountId) };
      });
      const results = await Promise.allSettled(
        pinned.map(({ client, rawId }) => client.mail.delete.mutate({ id: rawId })),
      );
      const deleted = new Set(
        pinned.filter((_, index) => results[index]?.status === 'fulfilled').map((item) => item.id),
      );
      setMail((current) => ({
        ...current,
        bulkSelected: current.bulkSelected.filter((id) => !deleted.has(id)),
      }));
      if (openThreadId && deleted.has(openThreadId)) {
        void setReplyState((current) => ({
          threadId: null,
          mode: null,
          activeReplyId: null,
          replyDraftId: null,
          draftId: current.isComposeOpen ? current.draftId : null,
        }));
      }
      await Promise.all([
        listQueryClient.invalidateQueries({ queryKey: [['mail']] }),
        ...[...new Set(pinned.map((item) => item.accountId))].map((accountId) =>
          getAccountQueryClient(accountId).invalidateQueries({ queryKey: [['mail']] }),
        ),
      ]);
      const failedCount = results.length - deleted.size;
      if (failedCount)
        throw new Error(`${deleted.size} deleted. ${failedCount} could not be deleted.`);
      return deleted.size;
    };
    void requestNavigation(() => {
      toast.promise(deleteTargets(), {
        loading: 'Deleting…',
        success: (count) => `${count} deleted`,
        error: (error) =>
          error instanceof Error ? error.message : 'Could not delete these emails.',
      });
    });
  };

  const getActions = useMemo(() => {
    if (isSpam) {
      return [
        {
          id: 'move-to-inbox',
          label: m['common.mail.moveToInbox'](),
          icon: <Inbox className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.SPAM, LABELS.INBOX),
          disabled: false,
        },
        {
          id: 'move-to-bin',
          label: m['common.mail.moveToBin'](),
          icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.SPAM, LABELS.TRASH),
          disabled: false,
        },
      ];
    }

    if (isBin) {
      return [
        {
          id: 'restore-from-bin',
          label: m['common.mail.restoreFromBin'](),
          icon: <Inbox className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.TRASH, LABELS.INBOX),
          disabled: false,
        },
        {
          id: 'delete-from-bin',
          label: m['common.mail.deleteFromBin'](),
          icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleDelete(),
        },
      ];
    }

    if (isSnoozedFolder) {
      return [
        {
          id: 'unsnooze',
          label: 'Unsnooze',
          icon: <Inbox className="mr-2.5 h-4 w-4 opacity-60" />,
          action: () => {
            const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];
            optimisticUnsnooze(targets, currentFolder);
            if (mail.bulkSelected.length) {
              setMail({ ...mail, bulkSelected: [] });
            }
          },
          disabled: false,
        },
        {
          id: 'move-to-bin',
          label: m['common.mail.moveToBin'](),
          icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.SNOOZED, LABELS.TRASH),
          disabled: false,
        },
      ];
    }

    if (isArchiveFolder || !isInbox) {
      return [
        {
          id: 'move-to-inbox',
          label: m['common.mail.unarchive'](),
          icon: <Inbox className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove('', LABELS.INBOX),
          disabled: false,
        },
        {
          id: 'move-to-bin',
          label: m['common.mail.moveToBin'](),
          icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove('', LABELS.TRASH),
          disabled: false,
        },
      ];
    }

    if (isSent) {
      return [
        {
          id: 'archive',
          label: m['common.mail.archive'](),
          icon: <Archive className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.SENT, ''),
          disabled: false,
        },
        {
          id: 'move-to-bin',
          label: m['common.mail.moveToBin'](),
          icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
          action: handleMove(LABELS.SENT, LABELS.TRASH),
          disabled: false,
        },
      ];
    }

    return [
      {
        id: 'archive',
        label: m['common.mail.archive'](),
        icon: <Archive className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleMove(LABELS.INBOX, ''),
        disabled: false,
      },
      {
        id: 'move-to-spam',
        label: m['common.mail.moveToSpam'](),
        icon: <ArchiveX className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleMove(LABELS.INBOX, LABELS.SPAM),
        disabled: !isInbox,
      },
      {
        id: 'move-to-bin',
        label: m['common.mail.moveToBin'](),
        icon: <Trash className="mr-2.5 h-4 w-4 opacity-60" />,
        action: handleMove(LABELS.INBOX, LABELS.TRASH),
        disabled: false,
      },
    ];
  }, [isSpam, isBin, isArchiveFolder, isInbox, isSent, handleMove, handleDelete]);

  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [createLabelOpen, setCreateLabelOpen] = useState(false);

  const handleOpenCreateLabel = useCallback(() => {
    setCreateLabelOpen(true);
  }, []);

  const handleSnoozeConfirm = (wakeAt: Date) => {
    const targets = mail.bulkSelected.length ? mail.bulkSelected : [threadId];
    optimisticSnooze(targets, currentFolder, wakeAt);
    setSnoozeOpen(false);
  };

  const handleCreateLabel = async (data: LabelType) => {
    const labelData = {
      name: data.name,
      color: {
        backgroundColor: data.color?.backgroundColor || '#202020',
        textColor: data.color?.textColor || '#FFFFFF',
      },
    };

    try {
      const promise = createLabel(labelData).then(async (result) => {
        await refetchLabels();
        return result;
      });

      toast.promise(promise, {
        loading: m['common.labels.savingLabel'](),
        success: m['common.labels.saveLabelSuccess'](),
        error: m['common.labels.failedToSaveLabel'](),
      });

      await promise;
    } catch (error) {
      console.error('Failed to create label:', error);
    } finally {
      setCreateLabelOpen(false);
    }
  };

  const otherActions: EmailAction[] = useMemo(
    () => [
      {
        id: 'toggle-read',
        label: isUnread ? m['common.mail.markAsRead']() : m['common.mail.markAsUnread'](),
        icon: !isUnread ? (
          <Mail className="mr-2.5 h-4 w-4 fill-[#9D9D9D] dark:fill-[#9D9D9D]" />
        ) : (
          <MailOpen className="mr-2.5 h-4 w-4 opacity-60" />
        ),
        action: handleReadUnread,
        disabled: false,
      },
      {
        id: 'toggle-important',
        label: isImportant
          ? m['common.mail.removeFromImportant']()
          : m['common.mail.markAsImportant'](),
        icon: <ExclamationCircle className="mr-2.5 h-4 w-4 fill-[#9D9D9D] dark:fill-[#9D9D9D]" />,
        action: handleToggleImportant,
      },
      {
        id: 'favorite',
        label: isStarred ? m['common.mail.removeFavorite']() : m['common.mail.addFavorite'](),
        icon: isStarred ? (
          <StarOff className="mr-2.5 h-4 w-4 opacity-60" />
        ) : (
          <Star className="mr-2.5 h-4 w-4 opacity-60" />
        ),
        action: handleFavorites,
      },
      {
        id: 'snooze',
        label: 'Snooze',
        icon: <Clock className="mr-2.5 h-4 w-4 opacity-60" />,
        action: () => setSnoozeOpen(true),
        disabled: false,
      },
    ],
    [isUnread, isImportant, isStarred, m, handleReadUnread, handleToggleImportant, handleFavorites],
  );

  const renderAction = (action: EmailAction) => {
    return (
      <ContextMenuItem
        key={action.id}
        onClick={action.action}
        disabled={action.disabled}
        className="font-normal"
      >
        {action.icon}
        {action.label}
        {action.shortcut && <ContextMenuShortcut>{action.shortcut}</ContextMenuShortcut>}
      </ContextMenuItem>
    );
  };

  return (
    <>
      <LabelDialog
        open={createLabelOpen}
        onOpenChange={setCreateLabelOpen}
        onSubmit={handleCreateLabel}
      />
      <ContextMenu>
        <ContextMenuTrigger disabled={isLoading || isFetching} className="w-full">
          {children}
        </ContextMenuTrigger>
        <ContextMenuContent
          className="dark:bg-panelDark w-56 overflow-y-auto bg-white"
          onContextMenu={(e) => e.preventDefault()}
        >
          {primaryActions.map(renderAction)}

          <ContextMenuSeparator className="bg-[#E7E7E7] dark:bg-[#252525]" />

          <ContextMenuSub>
            <ContextMenuSubTrigger className="font-normal">
              <Tag className="mr-2.5 h-4 w-4 opacity-60" />
              {m['common.mail.labels']()}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="dark:bg-panelDark max-h-[520px] w-48 overflow-y-auto bg-white">
              <LabelsList
                threadId={threadId}
                bulkSelected={mail.bulkSelected}
                onCreateLabel={handleOpenCreateLabel}
              />
            </ContextMenuSubContent>
          </ContextMenuSub>

          <ContextMenuSub>
            <ContextMenuSubTrigger className="font-normal">
              <FolderIcon className="mr-2.5 h-4 w-4 opacity-60" />
              Save to folder
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="dark:bg-panelDark max-h-[520px] w-48 overflow-y-auto bg-white">
              <SaveToFolderList threadId={threadId} bulkSelected={mail.bulkSelected} />
            </ContextMenuSubContent>
          </ContextMenuSub>

          <ContextMenuSeparator className="bg-[#E7E7E7] dark:bg-[#252525]" />

          {getActions.map(renderAction)}

          <ContextMenuSeparator className="bg-[#E7E7E7] dark:bg-[#252525]" />

          {otherActions.map(renderAction)}
        </ContextMenuContent>
      </ContextMenu>
      <SnoozeDialog
        open={snoozeOpen}
        onOpenChange={setSnoozeOpen}
        onConfirm={handleSnoozeConfirm}
      />
    </>
  );
}
