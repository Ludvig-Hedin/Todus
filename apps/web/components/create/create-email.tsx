import {
  useUndoSend,
  type EmailData,
  deserializeFiles,
  readUndoEmailData,
  removeUndoEmailData,
} from '@/hooks/use-undo-send';
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { useActiveConnection } from '@/hooks/use-connections';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { cleanEmailAddresses } from '@/lib/email-utils';

import { AccountQueryProvider, useTRPC } from '@/providers/query-provider';
import { EmailComposer, type EmailComposerHandle } from './email-composer';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useSettings } from '@/hooks/use-settings';
import { useSession } from '@/lib/auth-client';
import { serializeFiles } from '@/lib/schemas';
import { useDraft } from '@/hooks/use-drafts';

import { restoreDraftAttachments } from '@/lib/restore-draft-attachments';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { Button } from '@/components/ui/button';
import { X } from '../icons/icons';
import posthog from 'posthog-js';
import { toast } from 'sonner';
import './prosemirror.css';

type CreateEmailProps = {
  initialTo?: string;
  initialSubject?: string;
  initialBody?: string;
  initialCc?: string;
  initialBcc?: string;
  draftId?: string | null;
};

function undoConnectionId(ownerId: string | null, token: string | null): string | null {
  return readUndoEmailData(ownerId, token)?.connectionId ?? null;
}

export function CreateEmail(props: CreateEmailProps) {
  const session = useSession();
  const confirmedOwner = useRef<string | null>(null);
  if (session.data?.user?.id) confirmedOwner.current = session.data.user.id;
  else if (!session.isPending && !session.error) confirmedOwner.current = null;
  return (
    <CreateEmailForOwner
      key={confirmedOwner.current ?? 'anonymous'}
      {...props}
      ownerId={confirmedOwner.current}
    />
  );
}

function CreateEmailForOwner({ ownerId, ...props }: CreateEmailProps & { ownerId: string | null }) {
  const { data: defaultConnection } = useActiveConnection();
  const [undoToken] = useQueryState('composeSession');
  const [connectionId, setConnectionId] = useState<string | null>(
    () => undoConnectionId(ownerId, undoToken) ?? defaultConnection?.id ?? null,
  );
  const changeSessionScope = useCallback(
    (token: string | null) => {
      setConnectionId(undoConnectionId(ownerId, token) ?? defaultConnection?.id ?? null);
    },
    [defaultConnection?.id, ownerId],
  );
  useEffect(() => {
    if (!connectionId && defaultConnection?.id) setConnectionId(defaultConnection.id);
  }, [connectionId, defaultConnection?.id]);
  // Wait for the sending account before mounting a draft editor.
  if (!defaultConnection && !connectionId) return null;
  return (
    <AccountQueryProvider connectionId={connectionId ?? defaultConnection!.id}>
      <CreateEmailContent {...props} ownerId={ownerId} onSessionScopeChange={changeSessionScope} />
    </AccountQueryProvider>
  );
}

function CreateEmailContent({
  initialTo = '',
  initialSubject = '',
  initialBody = '',
  initialCc = '',
  initialBcc = '',
  draftId: propDraftId,
  onSessionScopeChange,
  ownerId,
}: CreateEmailProps & {
  ownerId: string | null;
  onSessionScopeChange: (token: string | null) => void;
}) {
  const { data: session } = useSession();

  const { data: aliases } = useEmailAliases();
  const [draftId, setDraftId] = useQueryState('draftId');
  const initialPropDraftIdRef = useRef(draftId ? null : (propDraftId ?? null));
  const requestedDraftId = draftId ?? initialPropDraftIdRef.current;
  const [activeDraftId, setActiveDraftId] = useState(requestedDraftId);
  const [undoToken, setUndoToken] = useQueryState('composeSession');
  const [activeUndoToken, setActiveUndoToken] = useState(undoToken);
  // Read mailto / Web-Share-Target fields from the URL so deep links like
  // /mail/inbox?isComposeOpen=true&to=…&subject=…&body=… prefill the
  // composer instead of silently dropping the payload. CreateEmail is the
  // only consumer of these flags app-wide (mounted by app-sidebar).
  const [queryTo] = useQueryState('to');
  const [querySubject] = useQueryState('subject');
  const [queryBody] = useQueryState('body');
  const [queryCc] = useQueryState('cc');
  const [queryBcc] = useQueryState('bcc');
  const resolvedTo = queryTo ?? initialTo;
  const resolvedSubject = querySubject ?? initialSubject;
  const resolvedBody = queryBody ?? initialBody;
  const resolvedCc = queryCc ?? initialCc;
  const resolvedBcc = queryBcc ?? initialBcc;
  const [, setIsDraftFailed] = useState(false);
  const trpc = useTRPC();
  const { mutateAsync: sendEmail } = useMutation(trpc.mail.send.mutationOptions());
  const [isComposeOpen, setIsComposeOpen] = useQueryState('isComposeOpen');
  const [, setComposeState] = useQueryStates({
    isComposeOpen: parseAsString,
    draftId: parseAsString,
    composeSession: parseAsString,
    threadId: parseAsString,
    activeReplyId: parseAsString,
    replyDraftId: parseAsString,
    to: parseAsString,
    subject: parseAsString,
    body: parseAsString,
    cc: parseAsString,
    bcc: parseAsString,
  });
  const composerRef = useRef<EmailComposerHandle | null>(null);
  const locallySavedDraftIdRef = useRef<string | null>(null);
  const sessionIdentityRef = useRef({ draftId: requestedDraftId, undoToken });
  const latestSessionRequestRef = useRef({
    draftId: requestedDraftId,
    undoToken,
    generation: 0,
  });
  const sessionTransitionRef = useRef(false);
  const closingRef = useRef(false);
  const composeOpenRef = useRef(!!isComposeOpen);
  composeOpenRef.current = !!isComposeOpen && !closingRef.current;
  const wasComposeOpenRef = useRef(!!isComposeOpen);
  const [composerKey, setComposerKey] = useState(0);
  const [transitionRevision, setTransitionRevision] = useState(0);
  const [hasComposerMounted, setHasComposerMounted] = useState(false);
  const [isSwitchingSession, setIsSwitchingSession] = useState(false);
  const {
    data: loadedDraft,
    isLoading: isDraftLoading,
    error: draftError,
    refetch: refetchDraft,
  } = useDraft(activeDraftId, {
    enabled: !!isComposeOpen && !hasComposerMounted,
    sessionKey: composerKey,
  });
  const mountedDraftRef = useRef<typeof loadedDraft>();
  const draft = hasComposerMounted ? mountedDraftRef.current : loadedDraft;
  const loadedDraftRef = useRef(draft);
  loadedDraftRef.current = draft;
  const registerComposer = useCallback((handle: EmailComposerHandle | null) => {
    composerRef.current = handle;
    if (handle) {
      mountedDraftRef.current = loadedDraftRef.current;
      setHasComposerMounted(true);
    }
  }, []);
  const handleDraftSaved = useCallback((id: string) => {
    if (!composeOpenRef.current) return false;
    sessionIdentityRef.current.draftId = id;
    setActiveDraftId(id);
    // A requested switch already owns the URL; keep saving the old draft off-route.
    if (sessionTransitionRef.current) return false;
    locallySavedDraftIdRef.current = id;
    latestSessionRequestRef.current.draftId = id;
    return true;
  }, []);
  useEffect(() => {
    if (closingRef.current && isComposeOpen) return;
    const ownSaveUpdate =
      requestedDraftId === locallySavedDraftIdRef.current &&
      locallySavedDraftIdRef.current !== null &&
      undoToken === latestSessionRequestRef.current.undoToken;
    const latest = latestSessionRequestRef.current;
    if (!ownSaveUpdate && (latest.draftId !== requestedDraftId || latest.undoToken !== undoToken)) {
      latestSessionRequestRef.current = {
        draftId: requestedDraftId,
        undoToken,
        generation: latest.generation + 1,
      };
    }
    if (!isComposeOpen) {
      if (wasComposeOpenRef.current) {
        setComposerKey((key) => key + 1);
        latestSessionRequestRef.current.generation += 1;
      }
      wasComposeOpenRef.current = false;
      setHasComposerMounted(false);
      locallySavedDraftIdRef.current = null;
      sessionIdentityRef.current = { draftId: requestedDraftId, undoToken };
      setActiveUndoToken(undoToken);
      setActiveDraftId(requestedDraftId);
      onSessionScopeChange(undoToken);
      return;
    }
    wasComposeOpenRef.current = true;
    if (sessionTransitionRef.current) return;
    const desired = { ...latestSessionRequestRef.current };
    if (
      desired.draftId === sessionIdentityRef.current.draftId &&
      desired.undoToken === sessionIdentityRef.current.undoToken
    ) {
      locallySavedDraftIdRef.current = null;
      return;
    }

    sessionTransitionRef.current = true;
    void (async () => {
      try {
        const saved = await (composerRef.current?.saveDraft() ?? Promise.resolve(true));
        if (
          !composeOpenRef.current ||
          desired.generation !== latestSessionRequestRef.current.generation
        ) {
          return;
        }
        if (!saved) {
          const previous = { ...sessionIdentityRef.current };
          latestSessionRequestRef.current = {
            ...previous,
            generation: desired.generation + 1,
          };
          await Promise.all([setDraftId(previous.draftId), setUndoToken(previous.undoToken)]);
          return;
        }
        setIsSwitchingSession(true);
        locallySavedDraftIdRef.current = null;
        sessionIdentityRef.current = desired;
        setHasComposerMounted(false);
        setActiveUndoToken(desired.undoToken);
        setActiveDraftId(desired.draftId);
        onSessionScopeChange(desired.undoToken);
        setComposerKey((key) => key + 1);
        await Promise.all([setDraftId(desired.draftId), setUndoToken(desired.undoToken)]);
      } catch (error) {
        console.error('Could not switch compose sessions:', error);
        toast.error('Could not open another draft. Your current message is still here.');
      } finally {
        sessionTransitionRef.current = false;
        setIsSwitchingSession(false);
        setTransitionRevision((revision) => revision + 1);
      }
    })();
  }, [
    isComposeOpen,
    requestedDraftId,
    undoToken,
    setDraftId,
    setUndoToken,
    transitionRevision,
    onSessionScopeChange,
  ]);
  const { data: activeConnection } = useActiveConnection();
  const { data: settings, isLoading: settingsLoading } = useSettings();
  const { handleUndoSend } = useUndoSend();
  // If there was an error loading the draft, set the failed state
  useEffect(() => {
    if (draftError) {
      console.error('Error loading draft:', draftError);
      setIsDraftFailed(true);
      toast.error('Failed to load draft');
    }
  }, [draftError]);

  const { data: activeAccount } = useActiveConnection();

  const userEmail = activeAccount?.email || activeConnection?.email || session?.user?.email || '';
  const userName = activeAccount?.name || activeConnection?.name || session?.user?.name || '';

  const handleSendEmail = async (data: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    message: string;
    attachments: File[];
    fromEmail?: string;
    scheduleAt?: string;
    includeSignature?: boolean;
    signatureHtml?: string;
    clientSendId: string;
    draftId?: string;
  }) => {
    if (!activeConnection)
      throw new Error('The sending account is still loading. Please try again.');
    const fromEmail = data.fromEmail || aliases?.[0]?.email || userEmail;

    const result = await sendEmail({
      clientSendId: data.clientSendId,
      to: data.to.map((email) => ({ email, name: email.split('@')[0] || email })),
      cc: data.cc?.map((email) => ({ email, name: email.split('@')[0] || email })),
      bcc: data.bcc?.map((email) => ({ email, name: email.split('@')[0] || email })),
      subject: data.subject,
      message: data.message + (data.signatureHtml ?? ''),

      attachments: await serializeFiles(data.attachments),
      fromEmail: userName.trim() ? `${userName.replace(/[<>]/g, '')} <${fromEmail}>` : fromEmail,
      draftId: data.draftId ?? activeDraftId ?? undefined,
      threadId: draft?.threadId ?? draft?.rawMessage?.threadId ?? undefined,
      headers: {
        ...(draft?.headers?.['In-Reply-To'] !== undefined
          ? { 'In-Reply-To': draft.headers['In-Reply-To'] }
          : {}),
        ...(draft?.headers?.References !== undefined
          ? { References: draft.headers.References }
          : {}),
      },
      scheduleAt: data.scheduleAt,
    });

    if (!result.success) {
      throw new Error('error' in result ? result.error : 'Failed to send email');
    }

    // Track different email sending scenarios
    if (data.cc && data.cc.length > 0 && data.bcc && data.bcc.length > 0) {
      posthog.capture('Create Email Sent with CC and BCC');
    } else if (data.cc && data.cc.length > 0) {
      posthog.capture('Create Email Sent with CC');
    } else if (data.bcc && data.bcc.length > 0) {
      posthog.capture('Create Email Sent with BCC');
    } else {
      posthog.capture('Create Email Sent');
    }

    handleUndoSend(result, settings, {
      to: data.to,
      cc: data.cc,
      bcc: data.bcc,
      subject: data.subject,
      message: data.message,
      attachments: data.attachments,
      fromEmail,
      connectionId: activeConnection.id,
      scheduleAt: data.scheduleAt,
    });
  };

  useEffect(() => {
    const initialId = initialPropDraftIdRef.current;
    if (!initialId) return;
    void setDraftId(initialId).then(() => {
      initialPropDraftIdRef.current = null;
    });
  }, [setDraftId]);

  // Process initial email addresses
  const processInitialEmails = (emailStr: string) => {
    if (!emailStr) return [];
    const cleanedAddresses = cleanEmailAddresses(emailStr);
    return cleanedAddresses || [];
  };

  const clearUndoData = () => {
    removeUndoEmailData(ownerId, activeUndoToken);
  };

  const closeComposer = () => {
    closingRef.current = true;
    composeOpenRef.current = false;
    initialPropDraftIdRef.current = null;
    locallySavedDraftIdRef.current = null;
    latestSessionRequestRef.current = {
      draftId: null,
      undoToken: null,
      generation: latestSessionRequestRef.current.generation + 1,
    };
    clearUndoData();
    void setComposeState({
      isComposeOpen: null,
      draftId: null,
      composeSession: null,
      threadId: null,
      activeReplyId: null,
      replyDraftId: null,
      to: null,
      subject: null,
      body: null,
      cc: null,
      bcc: null,
    })
      .then(() => {
        if (new URLSearchParams(window.location.search).get('isComposeOpen')) {
          throw new Error('Compose close was not applied to the URL');
        }
        closingRef.current = false;
        setTransitionRevision((revision) => revision + 1);
      })
      .catch(() => {
        closingRef.current = false;
        toast.error('Could not close the compose pane. Please try again.');
      });
  };

  const undoEmailData = useMemo((): EmailData | null => {
    if (isComposeOpen !== 'true') return null;
    const storedData = readUndoEmailData(ownerId, activeUndoToken);
    if (!storedData) return null;

    try {
      return { ...storedData, attachments: deserializeFiles(storedData.attachments) };
    } catch (error) {
      console.error('Failed to parse undo email data:', error);
      return null;
    }
  }, [isComposeOpen, activeUndoToken, ownerId]);

  const typedDraft = draft;
  const restoredAttachments = useMemo(() => {
    try {
      return { files: restoreDraftAttachments(draft?.attachments), error: null };
    } catch (error) {
      return {
        files: [],
        error: error instanceof Error ? error.message : 'Could not restore this draft.',
      };
    }
  }, [draft?.attachments]);

  const handleDialogClose = (open: boolean) => {
    if (!open && composerRef.current) {
      composerRef.current.requestClose();
      return;
    }
    if (open) void setIsComposeOpen('true');
    else closeComposer();
  };

  return (
    <>
      {/* Keep the inbox usable while the guarded compose pane stays mounted. */}
      <Sheet open={!!isComposeOpen} onOpenChange={handleDialogClose} modal={false}>
        <SheetContent
          side="right"
          hideOverlay
          // All close controls use the composer's full-form save guard.
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            handleDialogClose(false);
          }}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className="flex h-screen w-full max-w-[760px] flex-col border-l bg-[#FAFAFA] p-0 shadow-2xl sm:max-w-[760px] dark:bg-[#141414]"
        >
          <SheetTitle className="sr-only">Compose email</SheetTitle>
          <SheetDescription className="sr-only">
            Write and save an email. Sending requires the Send button.
          </SheetDescription>
          <div className="flex h-full min-h-0 flex-col gap-1 p-4">
            <div className="flex w-full justify-start">
              <button
                type="button"
                onClick={() => handleDialogClose(false)}
                className="dark:bg-panelDark flex cursor-pointer items-center gap-1 rounded-lg bg-[#F0F0F0] px-2 py-1 transition-colors hover:bg-gray-100 dark:hover:bg-[#404040]"
              >
                <X className="fill-muted-foreground mt-0.5 h-3.5 w-3.5 dark:fill-[#929292]" />
                <span className="text-muted-foreground text-sm font-medium dark:text-white">
                  esc
                </span>
              </button>
            </div>
            {!isComposeOpen ? null : !hasComposerMounted &&
              (draftError || restoredAttachments.error) ? (
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border p-4">
                <p role="alert" className="text-destructive text-sm">
                  {restoredAttachments.error ??
                    'Could not load this draft. Your saved draft is unchanged.'}
                </p>
                <Button variant="outline" size="sm" onClick={() => void refetchDraft()}>
                  Retry
                </Button>
              </div>
            ) : isSwitchingSession ||
              ((isDraftLoading || (!!activeDraftId && !typedDraft)) && !hasComposerMounted) ? (
              <div className="flex h-[600px] w-full items-center justify-center rounded-2xl border">
                <div className="text-center">
                  <div className="mx-auto mb-4 h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600"></div>
                  <p>Loading draft...</p>
                </div>
              </div>
            ) : (
              <EmailComposer
                key={composerKey}
                ref={registerComposer}
                onDraftSaved={handleDraftSaved}
                initialDraftId={activeDraftId}
                initialThreadId={typedDraft?.threadId ?? typedDraft?.rawMessage?.threadId ?? null}
                initialDraftHeaders={typedDraft?.headers}
                className="max-h-none min-h-0 max-w-none flex-1 rounded-2xl border"
                onSendEmail={handleSendEmail}
                initialMessage={undoEmailData?.message ?? typedDraft?.content ?? resolvedBody}
                initialTo={
                  undoEmailData?.to ||
                  typedDraft?.to?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(resolvedTo)
                }
                initialCc={
                  undoEmailData?.cc ||
                  typedDraft?.cc?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(resolvedCc)
                }
                initialBcc={
                  undoEmailData?.bcc ||
                  typedDraft?.bcc?.map((e: string) => e.replace(/[<>]/g, '')) ||
                  processInitialEmails(resolvedBcc)
                }
                onClose={closeComposer}
                initialAttachments={undoEmailData?.attachments || restoredAttachments.files}
                initialFromEmail={
                  undoEmailData?.fromEmail
                    ? processInitialEmails(undoEmailData.fromEmail)[0]
                    : typedDraft?.fromEmail
                }
                initialSubject={undoEmailData?.subject ?? typedDraft?.subject ?? resolvedSubject}
                autofocus={false}
                settingsLoading={settingsLoading}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
