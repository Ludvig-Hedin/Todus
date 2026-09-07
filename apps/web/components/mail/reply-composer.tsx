import { restoreDraftAttachments } from '@/lib/restore-draft-attachments';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { constructReplyBody, constructForwardBody } from '@/lib/utils';
import { useActiveConnection } from '@/hooks/use-connections';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { EmailComposer, type EmailComposerHandle } from '../create/email-composer';
import { useHotkeysContext } from 'react-hotkeys-hook';
import { useTRPC } from '@/providers/query-provider';
import { useMutation } from '@tanstack/react-query';
import { useUndoSend } from '@/hooks/use-undo-send';
import { useSettings } from '@/hooks/use-settings';
import { Button } from '@/components/ui/button';
import { useThread } from '@/hooks/use-threads';
import { useSession } from '@/lib/auth-client';
import { serializeFiles } from '@/lib/schemas';
import { useDraft } from '@/hooks/use-drafts';
import emailAddresses from 'email-addresses';
import type { Sender } from '@/types';
import posthog from 'posthog-js';

interface ReplyComposeProps {
  messageId: string;
  threadId: string;
  mode: 'reply' | 'replyAll' | 'forward';
  initialReplyDraftId: string | null;
  composerRef: RefObject<EmailComposerHandle | null>;
  onClose: () => void;
  onDraftSaved: (id: string) => void;
}

export default function ReplyCompose({
  messageId, threadId, mode, initialReplyDraftId, composerRef, onClose, onDraftSaved,
}: ReplyComposeProps) {
  const { enableScope, disableScope } = useHotkeysContext();
  const aliasesQuery = useEmailAliases();
  const { data: aliases } = aliasesQuery;
  const replyMountedRef = useRef(false);
  useEffect(() => {
    replyMountedRef.current = true;
    return () => { replyMountedRef.current = false; };
  }, []);
  const handleReplyDraftSaved = useCallback((id: string) => {
    if (replyMountedRef.current) onDraftSaved(id);
    return false;
  }, [onDraftSaved]);
  const closeReply = () => {
    replyMountedRef.current = false;
    onClose();
  };
  const { data: emailData, refetch } = useThread(threadId);
  const draftQuery = useDraft(initialReplyDraftId);
  const [draft, setInitialDraft] = useState<typeof draftQuery.data>();
  const draftCandidate = draft ?? draftQuery.data;
  const restoredAttachments = useMemo(() => {
    try {
      return { files: restoreDraftAttachments(draftCandidate?.attachments), error: null };
    } catch (error) {
      return {
        files: [],
        error: error instanceof Error ? error.message : 'Could not restore this draft.',
      };
    }
  }, [draftCandidate?.attachments]);
  useEffect(() => {
    if (!draft && draftQuery.data && !draftQuery.isError && !restoredAttachments.error) {
      setInitialDraft(draftQuery.data);
    }
  }, [draft, draftQuery.data, draftQuery.isError, restoredAttachments.error]);
  const trpc = useTRPC();
  const { mutateAsync: sendEmail } = useMutation(trpc.mail.send.mutationOptions());
  const { data: activeConnection } = useActiveConnection();
  const [aliasesReadyFor, setAliasesReadyFor] = useState<string | null>(null);
  useEffect(() => {
    if (activeConnection?.id && aliasesQuery.isFetched && !aliasesQuery.isError) {
      setAliasesReadyFor(activeConnection.id);
    }
  }, [activeConnection?.id, aliasesQuery.isFetched, aliasesQuery.isError]);
  const { data: settings, isLoading: settingsLoading } = useSettings();
  const { data: session } = useSession();
  const { handleUndoSend } = useUndoSend();

  // Find the specific message to reply to
  const replyToMessage =
    (messageId && emailData?.messages.find((msg) => msg.id === messageId)) || emailData?.latest;

  const originalSubject = replyToMessage?.subject?.trim() || '(no subject)';
  const subjectPrefix = mode === 'forward' ? 'Fwd' : 'Re';
  const alreadyPrefixed =
    mode === 'forward' ? /^(?:fw|fwd):/i.test(originalSubject) : /^re:/i.test(originalSubject);
  const replySubject =
    draft?.subject?.trim() ||
    (alreadyPrefixed ? originalSubject : `${subjectPrefix}: ${originalSubject}`);

  // Derive To/Cc recipients for the active mode and feed them to EmailComposer
  // as `initialTo` / `initialCc`. Previously these were computed in a useEffect
  // that never assigned them — reply To-field arrived empty and the user had
  // to retype the recipient (or hit the zod `to.min(1)` validation wall).
  const { computedTo, computedCc } = useMemo(() => {
    if (!replyToMessage || !mode || !activeConnection?.email) {
      return { computedTo: [] as string[], computedCc: [] as string[] };
    }

    const ownAddresses = new Set([
      activeConnection.email.toLowerCase(),
      ...(aliases ?? []).map((alias) => alias.email.toLowerCase()),
    ]);
    const senderIsSelf = ownAddresses.has(replyToMessage.sender.email.toLowerCase());
    const parsedReplyTo = replyToMessage.replyTo
      ? emailAddresses.parseReplyTo(replyToMessage.replyTo)
      : null;
    const replyAddresses = (parsedReplyTo ?? [])
      .flatMap((address) =>
        address.type === 'group'
          ? address.addresses.map((member) => member.address)
          : [address.address],
      )
      .filter((email) => email.trim().length > 0);
    const replyTargets = replyAddresses.length ? replyAddresses : [replyToMessage.sender.email];
    const to: string[] = [];
    const cc: string[] = [];
    const included = new Set(ownAddresses);
    const addRecipient = (target: string[], email: string) => {
      const trimmed = email.trim();
      const key = trimmed.toLowerCase();
      if (!trimmed || included.has(key)) return;
      included.add(key);
      target.push(trimmed);
    };

    if (mode === 'reply') {
      if (senderIsSelf) {
        const recipient = replyToMessage.to?.find(
          (person) => !ownAddresses.has(person.email.toLowerCase()),
        );
        if (recipient) addRecipient(to, recipient.email);
      } else {
        replyTargets.forEach((email) => addRecipient(to, email));
      }
      return { computedTo: to, computedCc: cc };
    }

    if (mode === 'replyAll') {
      if (!senderIsSelf) replyTargets.forEach((email) => addRecipient(to, email));
      replyToMessage.to?.forEach((recipient) => addRecipient(to, recipient.email));
      replyToMessage.cc?.forEach((recipient) => addRecipient(cc, recipient.email));
      return { computedTo: to, computedCc: cc };
    }

    return { computedTo: [] as string[], computedCc: [] as string[] };
  }, [mode, replyToMessage, activeConnection?.email, aliases]);

  const handleSendEmail = async (data: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    message: string;
    attachments: File[];
    scheduleAt?: string;
    fromEmail?: string;
    draftId?: string;
    signatureHtml?: string;
    clientSendId: string;
  }) => {
    if (!replyToMessage || !activeConnection?.email) {
      throw new Error('Wait for the message and sending account to load.');
    }

    try {
      const userEmail = activeConnection.email.toLowerCase();
      const userName = activeConnection.name || session?.user?.name || '';

      // Honor an explicit From picked in the composer first — alias-matching is
      // only the fallback when the user didn't choose. Previously the form's
      // `data.fromEmail` was discarded and every reply sent from the
      // alias-matched address, ignoring the picker.
      let fromEmail = data.fromEmail?.trim() || userEmail;

      if (!data.fromEmail && aliases && aliases.length > 0 && replyToMessage) {
        const allRecipients = [
          ...(replyToMessage.to || []),
          ...(replyToMessage.cc || []),
          ...(replyToMessage.bcc || []),
        ];
        const matchingAlias = aliases.find((alias) =>
          allRecipients.some(
            (recipient) => recipient.email.toLowerCase() === alias.email.toLowerCase(),
          ),
        );

        if (matchingAlias) {
          fromEmail = userName.trim()
            ? `${userName.replace(/[<>]/g, '')} <${matchingAlias.email}>`
            : matchingAlias.email;
        } else {
          const primaryEmail =
            aliases.find((alias) => alias.primary)?.email || aliases[0]?.email || userEmail;
          fromEmail = userName.trim()
            ? `${userName.replace(/[<>]/g, '')} <${primaryEmail}>`
            : primaryEmail;
        }
      }

      const toRecipients: Sender[] = data.to.map((email) => ({
        email,
        name: email.split('@')[0] || 'User',
      }));

      const ccRecipients: Sender[] | undefined = data.cc
        ? data.cc.map((email) => ({
            email,
            name: email.split('@')[0] || 'User',
          }))
        : undefined;

      const bccRecipients: Sender[] | undefined = data.bcc
        ? data.bcc.map((email) => ({
            email,
            name: email.split('@')[0] || 'User',
          }))
        : undefined;

      const signature = data.signatureHtml ?? '';

      const emailBody =
        mode === 'forward'
          ? constructForwardBody(
              data.message + signature,

              new Date(replyToMessage.receivedOn || '').toLocaleString(),
              { ...replyToMessage.sender, subject: replyToMessage.subject },
              replyToMessage.to,
              //   replyToMessage.decodedBody,
            )
          : constructReplyBody(
              data.message + signature,

              new Date(replyToMessage.receivedOn || '').toLocaleString(),
              replyToMessage.sender,
              toRecipients,
              //   replyToMessage.decodedBody,
            );

      const result = await sendEmail({
        clientSendId: data.clientSendId,
        to: toRecipients,
        cc: ccRecipients,
        bcc: bccRecipients,
        subject: data.subject.trim() || replySubject,
        message: emailBody,
        attachments: await serializeFiles(data.attachments),
        fromEmail: fromEmail,
        draftId: data.draftId ?? initialReplyDraftId ?? undefined,
        headers: {
          'In-Reply-To': replyToMessage?.messageId ?? '',
          References: [
            ...(replyToMessage?.references ? replyToMessage.references.split(' ') : []),
            replyToMessage?.messageId,
          ]
            .filter(Boolean)
            .join(' '),
          'Thread-Id': replyToMessage?.threadId ?? '',
        },
        threadId: replyToMessage?.threadId,
        isForward: mode === 'forward',
        originalMessage: replyToMessage.decodedBody,
        scheduleAt: data.scheduleAt,
      });

      if (!result.success) {
        throw new Error('error' in result ? result.error : 'Failed to send email');
      }

      posthog.capture('Reply Email Sent');

      // The shared composer closes only after its send callback has completed.
      void refetch();

      handleUndoSend(result, settings, {
        to: data.to,
        cc: data.cc,
        bcc: data.bcc,
        subject: data.subject.trim() || replySubject,
        message: data.message,
        attachments: data.attachments,
        fromEmail,
        scheduleAt: data.scheduleAt,
      });
    } catch (error) {
      console.error('Error sending email:', error);
      throw error;
    }
  };

  useEffect(() => {
    if (mode) {
      enableScope('compose');
    } else {
      disableScope('compose');
    }
    return () => {
      disableScope('compose');
    };
  }, [mode, enableScope, disableScope]);

  // Defensive coercion — drafts may arrive as `string[]`, `Sender[]` (from
  // listDrafts $raw), `string`, or null/undefined depending on whether the
  // draft was fetched via drafts.get or hydrated from a list payload.
  // Previously this only handled string|string[] and would throw
  // `email.trim is not a function` on Sender[] inputs, crashing the composer.
  const ensureEmailArray = (
    emails: string | Array<string | { name?: string; email?: string }> | undefined | null,
  ): string[] => {
    if (!emails) return [];
    const toEmailString = (entry: unknown): string => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const e = (entry as { email?: unknown }).email;
        if (typeof e === 'string') return e;
      }
      return '';
    };
    if (Array.isArray(emails)) {
      return emails
        .map(toEmailString)
        .map((email) => email.trim().replace(/[<>]/g, ''))
        .filter((email) => email.length > 0);
    }
    if (typeof emails === 'string') {
      return emails
        .split(',')
        .map((email) => email.trim())
        .filter((email) => email.length > 0)
        .map((email) => email.replace(/[<>]/g, ''));
    }
    return [];
  };

  if (!mode || !emailData) return null;
  const explicitDraftThreadId = draft?.threadId ?? draft?.rawMessage?.threadId;
  const replyThreadId = replyToMessage?.threadId ?? threadId;
  const wrongDraftThread = !!explicitDraftThreadId && explicitDraftThreadId !== replyThreadId;
  if ((initialReplyDraftId && !draft) || restoredAttachments.error || wrongDraftThread) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 rounded-2xl border p-4 text-sm">
        <p
          role={
            draftQuery.isError || restoredAttachments.error || wrongDraftThread ? 'alert' : 'status'
          }
        >
          {wrongDraftThread
            ? 'This draft belongs to another thread. Open it from Drafts.'
            : (restoredAttachments.error ??
              (draftQuery.isError ? 'Could not load this reply draft.' : 'Loading reply draft…'))}
        </p>
        {(draftQuery.isError || restoredAttachments.error) && (
          <Button
            size="sm"
            variant="outline"
            disabled={draftQuery.isFetching}
            onClick={() => void draftQuery.refetch()}
          >
            Retry
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={closeReply}>
          Cancel
        </Button>
      </div>
    );
  }
  if (!activeConnection?.id || aliasesReadyFor !== activeConnection.id) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 rounded-2xl border p-4 text-sm">
        <p role={aliasesQuery.isError ? 'alert' : 'status'}>
          {aliasesQuery.isError
            ? 'Could not load your reply addresses.'
            : 'Loading reply addresses…'}
        </p>
        {aliasesQuery.isError && (
          <Button
            size="sm"
            variant="outline"
            disabled={aliasesQuery.isFetching}
            onClick={() => void aliasesQuery.refetch()}
          >
            Retry
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={closeReply}>
          Cancel
        </Button>
      </div>
    );
  }

  const replyHeaders = draft?.headers ?? {
    'In-Reply-To': replyToMessage?.messageId,
    References: [replyToMessage?.references, replyToMessage?.messageId].filter(Boolean).join(' '),
  };
  return (
    <div className="w-full overflow-visible rounded-2xl border">
      <EmailComposer
        ref={composerRef}
        contextThreadId={threadId}
        replyMessageId={messageId}
        editorClassName="min-h-[50px]"
        className="max-w-none! w-full overflow-visible pb-1"
        onSendEmail={handleSendEmail}
        onClose={closeReply}
        initialDraftId={initialReplyDraftId}
        initialThreadId={explicitDraftThreadId ?? replyThreadId ?? null}
        initialDraftHeaders={{
          ...(replyHeaders['In-Reply-To'] ? { 'In-Reply-To': replyHeaders['In-Reply-To'] } : {}),
          ...(replyHeaders.References ? { References: replyHeaders.References } : {}),
        }}
        onDraftSaved={handleReplyDraftSaved}
        initialMessage={draft?.content ?? ''}
        initialAttachments={restoredAttachments.files}
        initialFromEmail={draft?.fromEmail}
        // Draft values (resumed reply) take precedence; otherwise use the
        // recipients derived from the original message for reply / reply-all.
        initialTo={draft?.to ? ensureEmailArray(draft.to) : computedTo}
        initialCc={draft?.cc ? ensureEmailArray(draft.cc) : computedCc}
        initialBcc={ensureEmailArray(draft?.bcc)}
        initialSubject={replySubject}
        autofocus={true}
        settingsLoading={settingsLoading}
        replyingTo={replyToMessage?.sender.email}
      />
    </div>
  );
}
