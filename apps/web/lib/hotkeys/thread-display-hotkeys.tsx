import { useCreateTaskFromThread } from '@/hooks/use-create-task-from-thread';
import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { mailNavigationCommandAtom } from '@/hooks/use-mail-navigation';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { enhancedKeyboardShortcuts } from '@/config/shortcuts';
import useMoveTo from '@/hooks/driver/use-move-to';
import useDelete from '@/hooks/driver/use-delete';
import { useShortcuts } from './use-hotkey-utils';
import { useThread } from '@/hooks/use-threads';
import { useParams } from 'react-router';
import { useSetAtom } from 'jotai';

const closeView = (event: KeyboardEvent) => {
  event.preventDefault();
};

export function ThreadDisplayHotkeys() {
  const scope = 'thread-display';
  const { requestNavigation } = useReplyNavigation();
  const [, setReplyState] = useQueryStates({
    mode: parseAsString,
    activeReplyId: parseAsString,
    replyDraftId: parseAsString,
    draftId: parseAsString,
    isComposeOpen: parseAsString,
  });
  const [openThreadId] = useQueryState('threadId');
  const { data: thread } = useThread(openThreadId);
  const params = useParams<{
    folder: string;
  }>();
  const { mutate: deleteThread } = useDelete();
  const { mutate: moveTo } = useMoveTo();
  const setMailNavigationCommand = useSetAtom(mailNavigationCommandAtom);
  const { createTaskFromThread } = useCreateTaskFromThread();

  const openReply = (mode: 'reply' | 'replyAll' | 'forward') => {
    if (!thread?.latest?.id) return;
    void requestNavigation(async () => {
      await setReplyState((current) => ({
        mode,
        activeReplyId: thread.latest?.id ?? null,
        replyDraftId: null,
        draftId: current.isComposeOpen ? current.draftId : null,
      }));
    });
  };

  const handlers = {
    closeView: () => closeView(new KeyboardEvent('keydown', { key: 'Escape' })),
    reply: () => {
      openReply('reply');
    },
    forward: () => {
      openReply('forward');
    },
    replyAll: () => {
      openReply('replyAll');
    },
    delete: () => {
      if (!openThreadId) return;
      void requestNavigation(() => {
        if (params.folder === 'bin') {
          deleteThread(openThreadId);
          setMailNavigationCommand('next');
        } else {
          moveTo({
            threadIds: [openThreadId],
            currentFolder: params.folder ?? 'inbox',
            destination: 'bin',
          });
          setMailNavigationCommand('next');
        }
      });
    },
    createTaskFromThread: () => {
      void createTaskFromThread();
    },
  };

  const threadDisplayShortcuts = enhancedKeyboardShortcuts.filter(
    (shortcut) => shortcut.scope === scope,
  );

  useShortcuts(threadDisplayShortcuts, handlers, { scope });

  return null;
}
