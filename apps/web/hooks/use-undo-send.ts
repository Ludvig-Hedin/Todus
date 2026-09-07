import { useActiveConnection } from '@/hooks/use-connections';
import { getSession, useSession } from '@/lib/auth-client';
import { parseAsString, useQueryStates } from 'nuqs';
import { toast } from 'sonner';
import { z } from 'zod';

import { getScopedTRPCClient, useConnectionScope } from '@/providers/query-provider';
import type { UserSettings } from '@zero/server/schemas';
import { isSendResult } from '@/lib/email-utils';

export type EmailData = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  message: string;
  attachments: File[];
  fromEmail?: string;
  connectionId?: string;
  scheduleAt?: string;
};

export type SerializedFile = {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  data: string;
};

type SerializableEmailData = Omit<EmailData, 'attachments'> & {
  attachments: SerializedFile[];
};

const undoRecordSchema = z.object({
  ownerId: z.string().min(1),
  token: z.string().min(1),
  email: z.object({
    to: z.array(z.string()),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional(),
    subject: z.string(),
    message: z.string(),
    fromEmail: z.string().optional(),
    connectionId: z.string().min(1),
    scheduleAt: z.string().optional(),
    attachments: z.array(
      z.object({
        name: z.string(),
        size: z.number(),
        type: z.string(),
        lastModified: z.number(),
        data: z.string(),
      }),
    ),
  }),
});

const undoStorageKey = (ownerId: string, token: string) =>
  `todus:undo-email:${encodeURIComponent(ownerId)}:${encodeURIComponent(token)}`;

/** Legacy records have no owner, so they must never become a new compose session. */
export function readUndoEmailData(ownerId: string | null | undefined, token: string | null) {
  if (typeof window === 'undefined') return null;
  try {
    localStorage.removeItem('undoEmailData');
    if (!ownerId || !token) return null;
    const record = undoRecordSchema.safeParse(
      JSON.parse(localStorage.getItem(undoStorageKey(ownerId, token)) ?? 'null'),
    );
    if (!record.success || record.data.ownerId !== ownerId || record.data.token !== token)
      return null;
    return record.data.email;
  } catch {
    return null;
  }
}

export function removeUndoEmailData(ownerId: string | null | undefined, token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('undoEmailData');
    if (ownerId && token) localStorage.removeItem(undoStorageKey(ownerId, token));
  } catch {
    /* Storage may be blocked by browser privacy settings. */
  }
}

const serializeFiles = async (files: File[]): Promise<SerializedFile[]> => {
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      size: file.size,
      type: file.type,
      lastModified: file.lastModified,
      data: await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      }),
    })),
  );
};

export const deserializeFiles = (serializedFiles: SerializedFile[]): File[] => {
  return serializedFiles.map(({ data, name, type, lastModified }) => {
    const byteString = atob(data);
    const byteArray = new Uint8Array(byteString.length);
    for (let i = 0; i < byteString.length; i++) {
      byteArray[i] = byteString.charCodeAt(i);
    }
    return new File([byteArray], name, { type, lastModified });
  });
};

export const useUndoSend = () => {
  const { data: session } = useSession();
  const scopedConnectionId = useConnectionScope();
  const { data: activeConnection } = useActiveConnection();
  const [, setComposeState] = useQueryStates({
    activeReplyId: parseAsString,
    mode: parseAsString,
    draftId: parseAsString,
    isComposeOpen: parseAsString,
    composeSession: parseAsString,
  });

  const handleUndoSend = (
    result: unknown,
    settings: { settings: UserSettings } | undefined,
    emailData?: EmailData,
  ) => {
    if (!isSendResult(result)) return;
    const wasUserScheduled = Boolean(emailData?.scheduleAt);
    if (!wasUserScheduled && !settings?.settings?.undoSendEnabled) return;

    const sendingConnectionId =
      emailData?.connectionId ?? scopedConnectionId ?? activeConnection?.id;
    const sendingOwnerId = session?.user?.id;
    const sendingClient = getScopedTRPCClient(sendingConnectionId ?? null);
    const { messageId, sendAt } = result;
    const timeRemaining = sendAt ? Math.max(0, sendAt - Date.now()) : 15_000;
    const cancelSend = async () => {
      try {
        const currentSession = await getSession();
        if (!sendingOwnerId || currentSession.data?.user?.id !== sendingOwnerId) {
          throw new Error('Sign in to the sending account before cancelling this message.');
        }
        const cancellation = await sendingClient.mail.unsend.mutate({ messageId });
        if (!cancellation.success) {
          throw new Error('error' in cancellation ? cancellation.error : 'Failed to cancel');
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to cancel');
        return;
      }

      if (wasUserScheduled) {
        toast.info('Schedule cancelled');
        return;
      }
      toast.info('Send cancelled');
      try {
        if (!emailData) return;
        const serializedAttachments = await serializeFiles(emailData.attachments);
        const currentSession = await getSession();
        if (
          !sendingOwnerId ||
          !sendingConnectionId ||
          currentSession.data?.user?.id !== sendingOwnerId
        ) {
          throw new Error('The signed-in account changed before the message could be reopened.');
        }
        const token = crypto.randomUUID();
        const serializableData: SerializableEmailData = {
          ...emailData,
          connectionId: sendingConnectionId,
          attachments: serializedAttachments,
        };
        const record = undoRecordSchema.parse({
          ownerId: sendingOwnerId,
          token,
          email: serializableData,
        });
        localStorage.removeItem('undoEmailData');
        localStorage.setItem(undoStorageKey(sendingOwnerId, token), JSON.stringify(record));
        await setComposeState({
          activeReplyId: null,
          mode: null,
          draftId: null,
          isComposeOpen: 'true',
          composeSession: token,
        });
      } catch (error) {
        console.error('Failed to restore cancelled email:', error);
        toast.error('Send cancelled, but the message could not be reopened. Check Drafts.');
      }
    };

    toast.success(wasUserScheduled ? 'Email scheduled' : 'Sending email…', {
      action: timeRemaining > 0 ? { label: 'Undo', onClick: cancelSend } : undefined,
      duration: wasUserScheduled ? 15_000 : Math.max(1, Math.min(15_000, timeRemaining)),
      closeButton: true,
    });
  };

  return { handleUndoSend };
};
