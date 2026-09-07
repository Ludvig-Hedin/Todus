import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EmailComposerHandle } from '@/components/create/email-composer';
import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { AccountQueryProvider } from '@/providers/query-provider';
import { useActiveConnection } from '@/hooks/use-connections';
import { parseAsString, useQueryStates } from 'nuqs';
import { parseThreadIdentity } from '@zero/shared';
import { Button } from '@/components/ui/button';
import { useThread } from '@/hooks/use-threads';
import { useSession } from '@/lib/auth-client';
import ReplyCompose from './reply-composer';
import { useBlocker } from 'react-router';

type ReplyMode = 'reply' | 'replyAll' | 'forward';
type ReplyRequest = {
  threadId: string | null;
  mode: string | null;
  activeReplyId: string | null;
  replyDraftId: string | null;
};
interface ReplySession {
  id: string;
  ownerId: string;
  connectionId: string;
  threadId: string;
  mode: ReplyMode;
  messageId: string;
  initialDraftId: string | null;
}
const requestKey = (value: ReplyRequest) => JSON.stringify(value);
const sameReply = (request: ReplyRequest, session: ReplySession) =>
  request.threadId === session.threadId &&
  request.mode === session.mode &&
  request.activeReplyId === session.messageId;

// One editor survives reader, viewport and query changes until its own save or discard finishes.
export function ReplyDock() {
  const { data: auth, isPending: authPending } = useSession();
  const { data: activeConnection } = useActiveConnection();
  const { requestNavigation, cancelPending } = useReplyNavigation();
  const [requested, setRequested] = useQueryStates({
    threadId: parseAsString,
    mode: parseAsString,
    activeReplyId: parseAsString,
    replyDraftId: parseAsString,
  });
  const [session, setSession] = useState<ReplySession | null>(null);
  const observed = useRef<string | null>(null);
  const dismissed = useRef<string | null>(null);
  const previousRequest = useRef<ReplyRequest>(requested);
  const requestedRef = useRef(requested);
  requestedRef.current = requested;
  const savedId = useRef<string | null>(null);
  const mounted = useRef(true);
  const ownerRef = useRef(auth?.user.id ?? null);
  if (auth?.user.id) ownerRef.current = auth.user.id;
  else if (!authPending) ownerRef.current = null;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = requestKey(requested);

  const release = useCallback((current: ReplySession) => {
    dismissed.current = requestKey({
      threadId: current.threadId,
      mode: current.mode,
      activeReplyId: current.messageId,
      replyDraftId: savedId.current,
    });
    setSession((value) => (value?.id === current.id ? null : value));
  }, []);

  const close = useCallback(
    (current: ReplySession) => {
      if (ownerRef.current !== current.ownerId) return;
      cancelPending();
      release(current);
      void setRequested((value) =>
        sameReply(value, current) ? { mode: null, activeReplyId: null, replyDraftId: null } : {},
      );
    },
    [cancelPending, release, setRequested],
  );

  const draftSaved = useCallback(
    (current: ReplySession, id: string) => {
      if (!mounted.current || ownerRef.current !== current.ownerId) return;
      savedId.current = id;
      void setRequested((value) => (sameReply(value, current) ? { replyDraftId: id } : {}));
    },
    [setRequested],
  );

  useEffect(() => {
    const ownerId = ownerRef.current;
    if (!ownerId || (session && session.ownerId !== ownerId)) {
      setSession(null);
      observed.current = key;
      return;
    }
    if (session && sameReply(requested, session) && requested.replyDraftId === savedId.current) {
      observed.current = key;
      previousRequest.current = requested;
      return;
    }
    if (observed.current === key && session) return;
    if (!session && dismissed.current === key) return;
    const previous = previousRequest.current;
    const inheritedReply =
      previous.threadId !== requested.threadId &&
      previous.mode === requested.mode &&
      previous.activeReplyId === requested.activeReplyId;
    let target: ReplySession | null = null;
    if (
      !inheritedReply &&
      requested.threadId &&
      requested.activeReplyId &&
      (requested.mode === 'reply' || requested.mode === 'replyAll' || requested.mode === 'forward')
    ) {
      let connectionId: string | null;
      try {
        connectionId =
          parseThreadIdentity(requested.threadId).connectionId ?? activeConnection?.id ?? null;
      } catch {
        return;
      }
      if (!connectionId) return;
      target = {
        id: crypto.randomUUID(),
        ownerId,
        connectionId,
        threadId: requested.threadId,
        messageId: requested.activeReplyId,
        mode: requested.mode,
        initialDraftId: requested.replyDraftId,
      };
    }
    observed.current = key;
    previousRequest.current = requested;
    if (!session && !target) {
      if (inheritedReply) {
        void setRequested((value) =>
          requestKey(value) === key ? { mode: null, activeReplyId: null, replyDraftId: null } : {},
        );
      }
      return;
    }
    void requestNavigation(() => {
      if (
        !mounted.current ||
        ownerRef.current !== ownerId ||
        requestKey(requestedRef.current) !== key
      )
        return;
      savedId.current = target?.initialDraftId ?? null;
      setSession(target);
      if (inheritedReply) {
        void setRequested((value) =>
          requestKey(value) === key ? { mode: null, activeReplyId: null, replyDraftId: null } : {},
        );
      }
    });
  }, [activeConnection?.id, key, requestNavigation, requested, session, setRequested]);

  if (!session || ownerRef.current !== session.ownerId) return null;
  return (
    <AccountQueryProvider connectionId={session.connectionId}>
      <ReplyDockSession
        key={session.id}
        session={session}
        onClose={() => close(session)}
        onRelease={() => release(session)}
        onDraftSaved={(id) => draftSaved(session, id)}
      />
    </AccountQueryProvider>
  );
}

function ReplyDockSession({
  session,
  onClose,
  onRelease,
  onDraftSaved,
}: {
  session: ReplySession;
  onClose: () => void;
  onRelease: () => void;
  onDraftSaved: (id: string) => void;
}) {
  const composerRef = useRef<EmailComposerHandle>(null);
  const { data: thread } = useThread(session.threadId);
  const { data: account } = useActiveConnection();
  const { register, requestNavigation } = useReplyNavigation();
  const callbacks = useRef({ onClose, onRelease });
  callbacks.current = { onClose, onRelease };
  const target = thread?.messages.find((message) => message.id === session.messageId);
  const blocker = useBlocker(() => true);
  const blockedLocation = useRef<string | null>(null);
  useLayoutEffect(
    () =>
      register({
        ownerId: session.ownerId,
        sessionId: session.id,
        save: () => composerRef.current?.saveDraft() ?? Promise.resolve(true),
        hasPendingChanges: () => composerRef.current?.hasPendingChanges() ?? false,
        focus: () => composerRef.current?.focus(),
        release: () => callbacks.current.onRelease(),
      }),
    [register, session.id, session.ownerId],
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      blockedLocation.current = null;
      return;
    }
    const key = blocker.location.key;
    if (blockedLocation.current === key) return;
    blockedLocation.current = key;
    void requestNavigation(() => blocker.proceed()).then((saved) => {
      if (!saved && blockedLocation.current === key) blocker.reset();
    });
  }, [blocker, requestNavigation]);

  return (
    <section
      aria-label="Reply draft"
      className="bg-background fixed bottom-0 right-0 z-40 flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-xl border shadow-xl sm:bottom-3 sm:right-3 sm:w-[min(40rem,calc(100vw-2rem))] sm:rounded-xl"
    >
      <header className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{target?.subject || 'Reply draft'}</p>
          <p className="text-muted-foreground truncate text-xs">
            {account?.email || 'Loading account'} · This reply stays with its original email.
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => (composerRef.current ? composerRef.current.requestClose() : onClose())}
        >
          Close
        </Button>
      </header>
      <div className="min-h-0 overflow-y-auto">
        <ReplyCompose
          messageId={session.messageId}
          threadId={session.threadId}
          mode={session.mode}
          initialReplyDraftId={session.initialDraftId}
          composerRef={composerRef}
          onClose={onClose}
          onDraftSaved={onDraftSaved}
        />
      </div>
    </section>
  );
}
