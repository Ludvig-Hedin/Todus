import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  loadBrowserAccountSignature,
  resolveAccountSignature,
  buildEmailSignature,
} from '@/lib/email-signature';
import { useActiveConnection } from '@/hooks/use-connections';
import { getSendAttemptId } from '@/lib/email-send-attempt';
import { useSession } from '@/lib/auth-client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { Check, Command, Loader, Paperclip, Plus, Type, X as XIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TextEffect } from '@/components/motion-primitives/text-effect';
import { useEmailAliases } from '@/hooks/use-email-aliases';
import { ScheduleSendPicker } from './schedule-send-picker';
import { sanitizeMentionHtml } from '@/lib/editor-mentions';
import useComposeEditor from '@/hooks/use-compose-editor';
import { CurvedArrow, Sparkles, X } from '../icons/icons';
import { useConnections } from '@/hooks/use-connections';
import { gitHubEmojis } from '@tiptap/extension-emoji';
import { AnimatePresence, motion } from 'motion/react';
import { zodResolver } from '@hookform/resolvers/zod';

import { useMutation, useIsRestoring } from '@tanstack/react-query';
import { useNetworkStatus } from '@/app/hooks/use-network-status';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';

import { cn, formatFileSize } from '@/lib/utils';
import { useThread } from '@/hooks/use-threads';
import { serializeFiles } from '@/lib/schemas';
import { Input } from '@/components/ui/input';
import { EditorContent } from '@tiptap/react';
import { useForm } from 'react-hook-form';
import { Button } from '../ui/button';
import { useQueryState } from 'nuqs';
import { Toolbar } from './toolbar';
import pluralize from 'pluralize';
import { toast } from 'sonner';
import { z } from 'zod';

import { RecipientAutosuggest } from '@/components/ui/recipient-autosuggest';
import { ImageCompressionSettings } from './image-compression-settings';
import type { ImageQuality } from '@/lib/image-compression';
import { compressImages } from '@/lib/image-compression';

const shortcodeRegex = /:([a-zA-Z0-9_+-]+):/g;
import { AvailabilityButton } from './availability-button';
import { TemplateButton } from './template-button';

type ThreadContent = {
  from: string;
  to: string[];
  body: string;
  cc?: string[];
  subject: string;
}[];

export interface EmailComposerHandle {
  requestClose: () => void;
  saveDraft: () => Promise<boolean>;
  hasPendingChanges: () => boolean;
  focus: () => void;
}

interface EmailComposerProps {
  initialTo?: string[];
  initialCc?: string[];
  initialBcc?: string[];
  initialSubject?: string;
  initialMessage?: string;
  initialAttachments?: File[];
  initialFromEmail?: string;
  initialDraftId?: string | null;
  initialThreadId?: string | null;
  contextThreadId?: string | null;
  replyMessageId?: string | null;
  initialDraftHeaders?: { 'In-Reply-To'?: string; References?: string };
  onDraftSaved?: (id: string) => boolean | void;
  replyingTo?: string;
  onSendEmail: (data: {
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
    draftId?: string;
    clientSendId: string;
  }) => Promise<void>;
  onClose?: () => void;
  className?: string;
  autofocus?: boolean;
  settingsLoading?: boolean;
  editorClassName?: string;
}

const schema = z.object({
  to: z.array(z.string().email()).min(1),
  subject: z.string().min(1),
  message: z.string().min(1),
  attachments: z.array(z.any()).optional(),
  headers: z.any().optional(),
  cc: z.array(z.string().email()).optional(),
  bcc: z.array(z.string().email()).optional(),
  threadId: z.string().optional(),
  fromEmail: z.string().optional(),
});

export const EmailComposer = forwardRef<EmailComposerHandle, EmailComposerProps>(
  function EmailComposer(
    {
      initialTo = [],
      initialCc = [],
      initialBcc = [],
      initialSubject = '',
      initialMessage = '',
      initialAttachments = [],
      initialFromEmail,
      initialDraftId,
      initialThreadId,
      contextThreadId,
      replyMessageId,
      initialDraftHeaders,
      onDraftSaved,
      onSendEmail,
      onClose,
      className,
      autofocus = false,
      settingsLoading = false,
      editorClassName,
    },
    ref,
  ) {
    const { data: aliases } = useEmailAliases();
    const connectionsQuery = useConnections();
    const { data: connectionsData } = connectionsQuery;
    const settingsQuery = useSettings({ freshOnMount: true });
    const isRestoringSettings = useIsRestoring();
    const { data: settings } = settingsQuery;
    const { isOnline } = useNetworkStatus();
    const [draftId, setDraftId] = useQueryState('draftId');
    const effectiveInitialDraftId = initialDraftId !== undefined ? initialDraftId : draftId;
    const initialUnsavedContent =
      !effectiveInitialDraftId &&
      Boolean(
        initialMessage.trim() ||
        initialSubject.trim() ||
        initialTo.length ||
        initialCc.length ||
        initialBcc.length ||
        initialAttachments.length,
      );
    const [showCc, setShowCc] = useState(initialCc.length > 0);
    const [showBcc, setShowBcc] = useState(initialBcc.length > 0);
    const [isLoading, setIsLoading] = useState(false);
    const [isSavingDraft, setIsSavingDraft] = useState(false);
    const [hasUnsavedChanges, setHasUnsavedChanges] = useState(initialUnsavedContent);
    const revisionRef = useRef(0);
    const [editRevision, setEditRevision] = useState(0);
    const [failedSaveRevision, setFailedSaveRevision] = useState<number | null>(null);
    const dirtyRef = useRef(initialUnsavedContent);
    const resettingRef = useRef(false);
    const saveInFlightRef = useRef<Promise<boolean> | null>(null);
    const markDirty = useCallback(() => {
      if (resettingRef.current) return;
      revisionRef.current += 1;
      setEditRevision(revisionRef.current);
      dirtyRef.current = true;
      setHasUnsavedChanges(true);
    }, []);
    const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
    const [messageLength, setMessageLength] = useState(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    // Used to scope the document-level paste listener to THIS composer instance.
    // without it, pasting an image into the search bar or another open composer
    // would attach the file to every EmailComposer on the page.
    const composerRootRef = useRef<HTMLDivElement>(null);
    const [requestedThreadId] = useQueryState('threadId');
    const threadId = contextThreadId !== undefined ? contextThreadId : requestedThreadId;
    const draftThreadIdRef = useRef(initialThreadId !== undefined ? initialThreadId : threadId);
    const draftHeadersRef = useRef(initialDraftHeaders);
    const [isComposeOpen, setIsComposeOpen] = useQueryState('isComposeOpen');
    const { data: emailData } = useThread(threadId ?? null);
    const { data: sendingSession } = useSession();
    const savedDraftIdRef = useRef(effectiveInitialDraftId ?? null);
    const [aiGeneratedMessage, setAiGeneratedMessage] = useState<string | null>(null);
    const [aiIsLoading, setAiIsLoading] = useState(false);
    const [isGeneratingSubject, setIsGeneratingSubject] = useState(false);
    const [showLeaveConfirmation, setShowLeaveConfirmation] = useState(false);
    const [scheduleAt, setScheduleAt] = useState<string>();
    const [isScheduleValid, setIsScheduleValid] = useState<boolean>(true);
    const [showAttachmentWarning, setShowAttachmentWarning] = useState(false);
    const [originalAttachments, setOriginalAttachments] = useState<File[]>(initialAttachments);
    const [imageQuality, setImageQuality] = useState<ImageQuality>(
      settings?.settings?.imageCompression || 'medium',
    );
    const [requestedReplyId] = useQueryState('activeReplyId');
    const activeReplyId = replyMessageId !== undefined ? replyMessageId : requestedReplyId;
    const [toggleToolbar, setToggleToolbar] = useState(false);
    const [isTemplateMenuOpen, setIsTemplateMenuOpen] = useState(false);
    const [includeSignature, setIncludeSignature] = useState(true);
    const { data: signatureAccount } = useActiveConnection();
    const signatureReady =
      !!sendingSession?.user.id &&
      settingsQuery.isSuccess &&
      settingsQuery.isFetchedAfterMount &&
      !settingsQuery.isFetching &&
      !isRestoringSettings &&
      !settings?.settingsReadError &&
      connectionsQuery.isSuccess &&
      !!signatureAccount?.id &&
      !!connectionsData?.connections.some((connection) => connection.id === signatureAccount.id);
    const accountSignature = useMemo(() => {
      if (!signatureReady || !signatureAccount?.id) return '';
      return resolveAccountSignature(
        settings?.settings.accountSignatures ?? {},
        signatureAccount.id,
        loadBrowserAccountSignature(signatureAccount.id),
      ).text;
    }, [signatureReady, settings?.settings.accountSignatures, signatureAccount?.id]);
    const [didOverrideSignature, setDidOverrideSignature] = useState(false);
    const processAndSetAttachments = async (
      filesToProcess: File[],
      quality: ImageQuality,
      showToast: boolean = false,
    ) => {
      // Keep the original files saveable while image compression is in flight.
      setValue('attachments', filesToProcess, { shouldDirty: true });
      markDirty();
      if (filesToProcess.length === 0) return;

      try {
        const compressedFiles = await compressImages(filesToProcess, {
          quality,
          maxWidth: 1920,
          maxHeight: 1080,
        });

        if (compressedFiles.length !== filesToProcess.length) {
          console.warn('Compressed files array length mismatch:', {
            original: filesToProcess.length,
            compressed: compressedFiles.length,
          });
          setValue('attachments', filesToProcess, { shouldDirty: true });
          markDirty();
          if (showToast) {
            toast.error('Image compression failed, using original files');
          }
          return;
        }

        setValue('attachments', compressedFiles, { shouldDirty: true });
        markDirty();

        if (showToast && quality !== 'original') {
          let totalOriginalSize = 0;
          let totalCompressedSize = 0;

          const imageFilesExist = filesToProcess.some((f) => f.type.startsWith('image/'));

          if (imageFilesExist) {
            filesToProcess.forEach((originalFile, index) => {
              if (originalFile.type.startsWith('image/') && compressedFiles[index]) {
                totalOriginalSize += originalFile.size;
                totalCompressedSize += compressedFiles[index].size;
              }
            });

            if (totalOriginalSize > totalCompressedSize) {
              const savings = (
                ((totalOriginalSize - totalCompressedSize) / totalOriginalSize) *
                100
              ).toFixed(1);
              if (parseFloat(savings) > 0.1) {
                toast.success(`Images compressed: ${savings}% smaller`);
              }
            }
          }
        }
      } catch (error) {
        console.error('Error compressing images:', error);
        setValue('attachments', filesToProcess, { shouldDirty: true });
        markDirty();
        if (showToast) {
          toast.error('Image compression failed, using original files');
        }
      }
    };

    const attachmentKeywords = [
      'attachment',
      'attached',
      'attaching',
      'see the file',
      'see the files',
    ];

    const trpc = useTRPC();
    const { mutateAsync: aiCompose } = useMutation(trpc.ai.compose.mutationOptions());
    const { mutateAsync: createDraft } = useMutation(trpc.drafts.create.mutationOptions());
    const { mutateAsync: generateEmailSubject } = useMutation(
      trpc.ai.generateEmailSubject.mutationOptions(),
    );

    const form = useForm<z.infer<typeof schema>>({
      resolver: zodResolver(schema as never),
      defaultValues: {
        to: initialTo,
        cc: initialCc,
        bcc: initialBcc,
        subject: initialSubject,
        message: initialMessage,
        attachments: initialAttachments,
        fromEmail:
          initialFromEmail ||
          settings?.settings?.defaultEmailAlias ||
          aliases?.find((alias) => alias.primary)?.email ||
          aliases?.[0]?.email ||
          '',
      },
    });

    const { watch, setValue, getValues } = form;
    useEffect(() => {
      const subscription = watch((_values, { name }) => {
        if (name && ['to', 'cc', 'bcc', 'subject', 'attachments', 'fromEmail'].includes(name)) {
          markDirty();
        }
      });
      return () => subscription.unsubscribe();
    }, [watch, markDirty]);
    const toEmails = watch('to');
    const ccEmails = watch('cc');
    const bccEmails = watch('bcc');
    const subjectInput = watch('subject');
    const attachments = watch('attachments');
    const fromEmail = watch('fromEmail');
    const fromOptions = useMemo(() => {
      const connectionOptions =
        connectionsData?.connections
          .filter((conn) => conn.id === signatureAccount?.id)
          .map((conn) => ({ value: conn.email })) ?? [];
      const aliasOptions =
        aliases
          ?.filter((alias) => !connectionOptions.some((option) => option.value === alias.email))
          .map((alias) => ({ value: alias.email })) ?? [];

      return [...connectionOptions, ...aliasOptions];
    }, [aliases, connectionsData?.connections, signatureAccount?.id]);

    const handleAttachment = async (newFiles: File[]) => {
      if (newFiles && newFiles.length > 0) {
        const newOriginals = [...originalAttachments, ...newFiles];
        setOriginalAttachments(newOriginals);
        await processAndSetAttachments(newOriginals, imageQuality, true);
      }
    };

    const removeAttachment = async (index: number) => {
      const newOriginals = originalAttachments.filter((_, i) => i !== index);
      setOriginalAttachments(newOriginals);
      await processAndSetAttachments(newOriginals, imageQuality);
      markDirty();
    };

    const editor = useComposeEditor({
      initialValue: initialMessage,
      isReadOnly: isLoading,
      surface: 'email-compose',
      onLengthChange: (length) => {
        markDirty();
        setMessageLength(length);
      },
      onModEnter: () => {
        void handleSend();
        return true;
      },
      onAttachmentsChange: async (files) => {
        await handleAttachment(files);
      },
      placeholder: 'Start your email here',
      autofocus,
      onTemplateCommand: () => {
        setIsTemplateMenuOpen(true);
      },
      onSignatureCommand: () => {
        setDidOverrideSignature(true);
        setIncludeSignature((current) => !current);
      },
    });

    // Add effect to focus editor when component mounts
    useEffect(() => {
      if (autofocus && editor) {
        const timeoutId = setTimeout(() => {
          editor.commands.focus('end');
        }, 100);
        return () => clearTimeout(timeoutId);
      }
    }, [editor, autofocus]);

    // Remove the TRPC query - we'll use the component's internal logic instead
    useEffect(() => {
      if (isComposeOpen === 'true' && editor) {
        editor.commands.focus();
      }
    }, [isComposeOpen, editor]);

    // Prevent browser navigation/refresh when there's unsaved content. Gating
    // on `hasUnsavedChanges` instead of polling `editor.getText()` correctly
    // includes attachments / scheduled state and avoids prompting the user
    // for a sibling EmailComposer's content (every composer used to register
    // its own listener at the document level).
    useEffect(() => {
      if (!hasUnsavedChanges) return;
      const handleBeforeUnload = (e: BeforeUnloadEvent) => {
        if (!dirtyRef.current) return;
        e.preventDefault();
        e.returnValue = ''; // Required for Chrome
      };
      window.addEventListener('beforeunload', handleBeforeUnload);
      return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [hasUnsavedChanges]);

    const proceedWithSend = async () => {
      try {
        if (isLoading || isSavingDraft) return;
        if (includeSignature && !signatureReady) {
          toast.error('Load your signature first, or turn Signature off to send without it.');
          return;
        }

        const values = getValues();

        // Validate recipient field
        if (!values.to || values.to.length === 0) {
          toast.error('Recipient is required');
          return;
        }

        if (!isScheduleValid) {
          toast.error('Please choose a valid date & time for scheduling');
          return;
        }

        setIsLoading(true);
        setAiGeneratedMessage(null);
        // Save draft before sending, we want to send drafts instead of sending new emails
        if (dirtyRef.current && !(await saveDraft())) return;

        const savedId = savedDraftIdRef.current;
        if (!savedId || !signatureAccount?.id || !sendingSession?.user.id) {
          throw new Error('Wait for the account and draft to finish saving before sending.');
        }
        await onSendEmail({
          clientSendId: await getSendAttemptId(
            sendingSession.user.id,
            signatureAccount.id,
            savedId,
          ),
          to: values.to,
          cc: showCc ? values.cc : undefined,
          bcc: showBcc ? values.bcc : undefined,
          subject: values.subject,
          message: sanitizeMentionHtml(editor.getHTML()),
          attachments: values.attachments || [],
          fromEmail: values.fromEmail,
          scheduleAt,
          includeSignature,
          signatureHtml: includeSignature
            ? buildEmailSignature(accountSignature, settings?.settings.todusSignature ?? true)
            : '',
          draftId: savedDraftIdRef.current ?? undefined,
        });
        resettingRef.current = true;
        editor.commands.clearContent(true);
        form.reset();
        resettingRef.current = false;
        dirtyRef.current = false;
        setHasUnsavedChanges(false);
        if (onClose) onClose();
        else void setIsComposeOpen(null);
      } catch (error) {
        console.error('Error sending email:', error);
        toast.error(error instanceof Error ? error.message : 'Failed to send email');
      } finally {
        setIsLoading(false);
      }
    };

    const handleSend = async () => {
      const values = getValues();
      const messageText = editor.getText().toLowerCase();
      const hasAttachmentKeywords = attachmentKeywords.some((keyword) => {
        const regex = new RegExp(`\\b${keyword.replace(/\s+/g, '\\s+')}\\b`, 'i');
        return regex.test(messageText);
      });

      if (hasAttachmentKeywords && (!values.attachments || values.attachments.length === 0)) {
        setShowAttachmentWarning(true);
        return;
      }

      await proceedWithSend();
    };

    const threadContent: ThreadContent = useMemo(() => {
      if (!emailData) return [];
      return emailData.messages.map((message) => {
        return {
          body: message.decodedBody ?? '',
          from: message.sender.name ?? message.sender.email,
          to: message.to.reduce<string[]>((to, recipient) => {
            if (recipient.name) {
              to.push(recipient.name);
            }
            return to;
          }, []),
          cc: message.cc?.reduce<string[]>((cc, recipient) => {
            if (recipient.name) {
              cc.push(recipient.name);
            }
            return cc;
          }, []),
          subject: message.subject,
        };
      });
    }, [emailData]);

    const handleAiGenerate = async () => {
      try {
        setIsLoading(true);
        setAiIsLoading(true);
        const values = getValues();

        const result = await aiCompose({
          prompt: editor.getText(),
          emailSubject: values.subject,
          to: values.to,
          cc: values.cc,
          threadMessages: threadContent,
        });

        setAiGeneratedMessage(result.newBody);
        // toast.success('Email generated successfully');
      } catch (error) {
        console.error('Error generating AI email:', error);
        toast.error('Failed to generate email');
      } finally {
        setIsLoading(false);
        setAiIsLoading(false);
      }
    };

    const saveDraft = useCallback(async (): Promise<boolean> => {
      while (saveInFlightRef.current) await saveInFlightRef.current;
      if (!dirtyRef.current) return true;
      if (!isOnline) {
        toast.error('You are offline. Keep this draft open until you reconnect.');
        return false;
      }
      if (aiGeneratedMessage || aiIsLoading || isGeneratingSubject) return false;

      const values = getValues();
      const message = editor.getHTML();
      const files = [...(values.attachments ?? [])];
      const hasAnyContent =
        editor.getText().trim().length > 0 ||
        values.subject.trim().length > 0 ||
        values.to.length > 0 ||
        (values.cc?.length ?? 0) > 0 ||
        (values.bcc?.length ?? 0) > 0 ||
        files.length > 0;
      if (!hasAnyContent && !savedDraftIdRef.current) {
        dirtyRef.current = false;
        setHasUnsavedChanges(false);
        setFailedSaveRevision(null);
        return true;
      }

      const savedRevision = revisionRef.current;
      const draftData = {
        to: values.to.join(', '),
        cc: values.cc?.join(', '),
        bcc: values.bcc?.join(', '),
        subject: values.subject,
        message,
        id: savedDraftIdRef.current,
        threadId: draftThreadIdRef.current || null,
        headers: draftHeadersRef.current,
        fromEmail: values.fromEmail || null,
      };
      const save = (async () => {
        setIsSavingDraft(true);
        try {
          const response = await createDraft({
            ...draftData,
            attachments: await serializeFiles(files),
          });
          if (!response?.id) throw new Error('The draft was not saved.');
          setFailedSaveRevision(null);
          savedDraftIdRef.current = response.id;
          const updateComposeUrl = onDraftSaved?.(response.id) !== false;
          // Provider success saves the draft. The URL must not delay a subsequent close.
          if (updateComposeUrl && draftId !== response.id) {
            void setDraftId(response.id).catch(() => {
              toast.error('Draft saved, but its link could not be updated.');
            });
          }
          setLastSavedAt(Date.now());
          const savedLatest = revisionRef.current === savedRevision;
          dirtyRef.current = !savedLatest;
          setHasUnsavedChanges(!savedLatest);
          return savedLatest;
        } catch (error) {
          setFailedSaveRevision(savedRevision);
          console.error('Error saving draft:', error);
          toast.error('Failed to save draft. Your changes are still here.');
          return false;
        } finally {
          saveInFlightRef.current = null;
          setIsSavingDraft(false);
        }
      })();
      saveInFlightRef.current = save;
      return save;
    }, [
      aiGeneratedMessage,
      aiIsLoading,
      createDraft,
      draftId,
      editor,
      getValues,
      isGeneratingSubject,
      isOnline,
      onDraftSaved,
      setDraftId,
      threadId,
    ]);

    const handleGenerateSubject = async () => {
      try {
        setIsGeneratingSubject(true);
        const messageText = editor.getText().trim();

        if (!messageText) {
          toast.error('Please enter some message content first');
          return;
        }

        const { subject } = await generateEmailSubject({ message: messageText });
        setValue('subject', subject);
        markDirty();
      } catch (error) {
        console.error('Error generating subject:', error);
        toast.error('Failed to generate subject');
      } finally {
        setIsGeneratingSubject(false);
      }
    };

    const handleClose = useCallback(() => {
      if (isLoading || aiGeneratedMessage || aiIsLoading || isGeneratingSubject) {
        toast.info('Finish the current send or AI action before closing this draft.');
        return;
      }
      if (dirtyRef.current || saveInFlightRef.current) {
        setShowLeaveConfirmation(true);
      } else {
        onClose?.();
      }
    }, [aiGeneratedMessage, aiIsLoading, isGeneratingSubject, isLoading, onClose]);

    useImperativeHandle(
      ref,
      () => ({
        requestClose: handleClose,
        saveDraft: () => {
          if (isLoading || aiGeneratedMessage || aiIsLoading || isGeneratingSubject) {
            toast.info('Finish the current send or AI action before leaving this draft.');
            return Promise.resolve(false);
          }
          return saveDraft();
        },
        hasPendingChanges: () =>
          Boolean(
            dirtyRef.current ||
            saveInFlightRef.current ||
            isLoading ||
            aiGeneratedMessage ||
            aiIsLoading ||
            isGeneratingSubject,
          ),
        focus: () => {
          editor.commands.focus();
        },
      }),
      [
        aiGeneratedMessage,
        aiIsLoading,
        editor,
        handleClose,
        isGeneratingSubject,
        isLoading,
        saveDraft,
      ],
    );

    useEffect(() => {
      const root = composerRootRef.current;
      if (!root) return;
      const handleEscape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || showLeaveConfirmation) return;
        event.preventDefault();
        event.stopPropagation();
        handleClose();
      };
      root.addEventListener('keydown', handleEscape);
      return () => root.removeEventListener('keydown', handleEscape);
    }, [handleClose, showLeaveConfirmation]);

    const confirmLeave = () => {
      dirtyRef.current = false;
      setHasUnsavedChanges(false);
      setShowLeaveConfirmation(false);
      onClose?.();
    };

    const saveAndClose = async () => {
      if (!(await saveDraft())) return;
      setShowLeaveConfirmation(false);
      onClose?.();
    };

    const cancelLeave = () => {
      setShowLeaveConfirmation(false);
    };

    // Component unmount protection
    useEffect(() => {
      return () => {
        // This cleanup runs when component is about to unmount
        const hasContent = editor?.getText()?.trim().length > 0;
        if (hasContent && !showLeaveConfirmation) {
          // If we have content and haven't shown confirmation, it means
          // the component is being unmounted unexpectedly
          console.warn('Email composer unmounting with unsaved content');
        }
      };
    }, [editor, showLeaveConfirmation]);

    const previouslyOnline = useRef(isOnline);
    useEffect(() => {
      if (isOnline && !previouslyOnline.current) setFailedSaveRevision(null);
      previouslyOnline.current = isOnline;
    }, [isOnline]);

    useEffect(() => {
      if (!hasUnsavedChanges || isSavingDraft || isLoading || !isOnline) return;
      if (failedSaveRevision === editRevision) return;

      const autoSaveTimer = setTimeout(() => {
        void saveDraft();
      }, 3000);

      return () => clearTimeout(autoSaveTimer);
    }, [
      editRevision,
      failedSaveRevision,
      hasUnsavedChanges,
      isSavingDraft,
      isLoading,
      isOnline,
      saveDraft,
    ]);

    useEffect(() => {
      const handlePasteFiles = (event: ClipboardEvent) => {
        // Scope the paste handler to this composer instance. without this
        // check, pasting an image into the search bar (or any other input)
        // would attach the file to every open EmailComposer.
        const root = composerRootRef.current;
        const target = event.target as Node | null;
        if (!root || !target || !root.contains(target)) return;

        const clipboardData = event.clipboardData;
        if (!clipboardData || !clipboardData.files.length) return;

        const pastedFiles = Array.from(clipboardData.files);
        if (pastedFiles.length > 0) {
          event.preventDefault();
          handleAttachment(pastedFiles);
          toast.success(`${pluralize('file', pastedFiles.length, true)} attached`);
        }
      };

      document.addEventListener('paste', handlePasteFiles);
      return () => {
        document.removeEventListener('paste', handlePasteFiles);
      };
    }, [handleAttachment]);

    // useHotkeys('meta+y', async (e) => {
    //   if (!editor.getText().trim().length && !subjectInput.trim().length) {
    //     toast.error('Please enter a subject or a message');
    //     return;
    //   }
    //   if (!subjectInput.trim()) {
    //     await handleGenerateSubject();
    //   }
    //   setAiGeneratedMessage(null);
    //   await handleAiGenerate();
    // });

    // keep fromEmail in sync when settings or aliases load afterwards
    useEffect(() => {
      const candidates = [
        settings?.settings?.defaultEmailAlias,
        aliases?.find((a) => a.primary)?.email,
        signatureAccount?.email,
        aliases?.[0]?.email,
      ];
      const preferred = candidates.find(
        (candidate) => candidate && fromOptions.some((option) => option.value === candidate),
      );
      const currentFromEmail = getValues('fromEmail');
      if (initialFromEmail && currentFromEmail === initialFromEmail) return;
      const currentIsValid =
        !currentFromEmail || fromOptions.some((option) => option.value === currentFromEmail);

      if ((!currentIsValid || !currentFromEmail) && preferred && currentFromEmail !== preferred) {
        setValue('fromEmail', preferred, { shouldDirty: false });
      }
    }, [
      settings?.settings?.defaultEmailAlias,
      aliases,
      fromOptions,
      getValues,
      initialFromEmail,
      setValue,
      signatureAccount?.email,
    ]);

    useEffect(() => {
      if (didOverrideSignature || !signatureReady) {
        return;
      }

      const signaturePreference =
        Boolean(accountSignature) || (settings?.settings?.todusSignature ?? true);
      setIncludeSignature(signaturePreference);
    }, [
      didOverrideSignature,
      signatureReady,
      accountSignature,
      settings?.settings?.todusSignature,
    ]);

    const handleQualityChange = async (newQuality: ImageQuality) => {
      setImageQuality(newQuality);
      await processAndSetAttachments(originalAttachments, newQuality, true);
    };

    const handleScheduleChange = useCallback((value?: string) => {
      setScheduleAt(value);
    }, []);

    const handleScheduleValidityChange = useCallback((valid: boolean) => {
      setIsScheduleValid(valid);
    }, []);

    const replaceEmojiShortcodes = (text: string): string => {
      if (!text.trim().length || !text.includes(':')) return text;
      return text.replace(shortcodeRegex, (match, shortcode): string => {
        const emoji = gitHubEmojis.find(
          (e) => e.shortcodes.includes(shortcode) || e.name === shortcode,
        );
        return emoji?.emoji ?? match;
      });
    };

    return (
      <div
        ref={composerRootRef}
        className={cn(
          'flex max-h-[500px] w-full max-w-[750px] flex-col overflow-hidden rounded-2xl bg-[#FAFAFA] shadow-sm dark:bg-[#202020]',
          className,
        )}
      >
        <div className="no-scrollbar dark:bg-panelDark flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl">
          {/* To, Cc, Bcc */}
          <div className="shrink-0 overflow-visible border-b border-[#E7E7E7] pb-2 dark:border-[#252525]">
            <div className="flex justify-between px-3 pt-3">
              <div className="flex w-full items-center gap-2">
                <p className="text-sm font-medium text-[#8C8C8C]">To:</p>
                <RecipientAutosuggest
                  control={form.control}
                  name="to"
                  placeholder="Enter email address"
                  disabled={isLoading}
                />
              </div>

              <div className="flex gap-1">
                <button
                  tabIndex={-1}
                  type="button"
                  className={cn(
                    'flex h-6 cursor-pointer items-center rounded-md border px-1.5 text-[12px] font-medium transition-colors',
                    showCc
                      ? 'border-mainBlue/30 bg-mainBlue/10 text-mainBlue'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground border-transparent',
                  )}
                  onClick={() => setShowCc(!showCc)}
                >
                  Cc
                </button>
                <button
                  tabIndex={-1}
                  type="button"
                  className={cn(
                    'flex h-6 cursor-pointer items-center rounded-md border px-1.5 text-[12px] font-medium transition-colors',
                    showBcc
                      ? 'border-mainBlue/30 bg-mainBlue/10 text-mainBlue'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground border-transparent',
                  )}
                  onClick={() => setShowBcc(!showBcc)}
                >
                  Bcc
                </button>
                {onClose && (
                  <button
                    tabIndex={-1}
                    className="flex h-full cursor-pointer items-center gap-2 rounded-sm px-1 py-0.5 text-sm font-medium text-[#8C8C8C] transition-colors hover:bg-gray-50 hover:text-[#A8A8A8] dark:hover:bg-[#404040]"
                    onClick={handleClose}
                  >
                    <X className="h-3.5 w-3.5 fill-[#9A9A9A]" />
                  </button>
                )}
              </div>
            </div>

            <div className={`flex flex-col gap-2 ${showCc || showBcc ? 'pt-2' : ''}`}>
              {/* CC Section */}
              {showCc && (
                <div className="flex items-center gap-2 px-3">
                  <p className="text-sm font-medium text-[#8C8C8C]">Cc:</p>
                  <RecipientAutosuggest
                    control={form.control}
                    name="cc"
                    placeholder="Enter email for Cc"
                    disabled={isLoading}
                  />
                </div>
              )}

              {/* BCC Section */}
              {showBcc && (
                <div className="flex items-center gap-2 px-3">
                  <p className="text-sm font-medium text-[#8C8C8C]">Bcc:</p>
                  <RecipientAutosuggest
                    control={form.control}
                    name="bcc"
                    placeholder="Enter email for Bcc"
                    disabled={isLoading}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Subject */}
          {!activeReplyId ? (
            <div className="flex items-center gap-2 border-b p-3">
              <p className="text-sm font-medium text-[#8C8C8C]">Subject:</p>
              <input
                className="h-4 w-full bg-transparent text-sm font-normal leading-normal text-black placeholder:text-[#797979] focus:outline-none dark:text-white/90"
                placeholder="Re: Design review feedback"
                value={subjectInput}
                onChange={(e) => {
                  const value = replaceEmojiShortcodes(e.target.value);
                  setValue('subject', value);
                  markDirty();
                }}
              />
              <button
                onClick={handleGenerateSubject}
                disabled={isLoading || isGeneratingSubject || messageLength < 1}
                className="cursor-pointer rounded p-1 transition-colors hover:bg-gray-50 dark:hover:bg-[#404040]"
              >
                <div className="flex items-center justify-center gap-2.5 pl-0.5">
                  <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
                    {isGeneratingSubject ? (
                      <Loader className="h-3.5 w-3.5 animate-spin fill-black dark:fill-white" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 fill-black dark:fill-white" />
                    )}
                  </div>
                </div>
              </button>
            </div>
          ) : null}

          {/* From picker for the active account and its aliases. */}
          {fromOptions.length > 1 ||
          (fromEmail ? !fromOptions.some((option) => option.value === fromEmail) : false) ? (
            <div className="flex items-center gap-2 border-b p-3">
              <p className="text-sm font-medium text-[#8C8C8C]">From:</p>
              <Select
                value={fromEmail || ''}
                onValueChange={(value) => {
                  setValue('fromEmail', value);
                  markDirty();
                }}
              >
                <SelectTrigger className="h-6 flex-1 border-0 bg-transparent p-0 text-sm font-normal text-black placeholder:text-[#797979] focus:outline-none focus:ring-0 dark:text-white/90">
                  <SelectValue placeholder="Select an email address" />
                </SelectTrigger>
                <SelectContent className="z-99999">
                  {/* Connection emails (each connected account) */}
                  {connectionsData?.connections
                    .filter((conn) => conn.id === signatureAccount?.id)
                    .map((conn) => (
                      <SelectItem key={`conn-${conn.id}`} value={conn.email}>
                        <div className="flex flex-row items-center gap-1.5">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: conn.color ?? '#007AFF' }}
                          />
                          <span className="text-sm">
                            {conn.name ? `${conn.name} <${conn.email}>` : conn.email}
                          </span>
                        </div>
                      </SelectItem>
                    ))}
                  {/* Additional aliases (same-connection aliases not already shown as connections) */}
                  {aliases
                    ?.filter((alias) => alias.email !== signatureAccount?.email)
                    .map((alias) => (
                      <SelectItem key={`alias-${alias.email}`} value={alias.email}>
                        <div className="flex flex-row items-center gap-1">
                          <span className="text-sm">
                            {alias.name ? `${alias.name} <${alias.email}>` : alias.email}
                          </span>
                          {alias.primary && <span className="text-xs text-[#8C8C8C]">Primary</span>}
                        </div>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {/* Message Content */}
          <div className="flex-1 overflow-y-auto border-t bg-[#FFFFFF] px-3 py-3 outline-white/5 dark:bg-[#202020]">
            <div
              onClick={() => {
                editor.commands.focus();
              }}
              className={cn(
                `min-h-[200px] w-full`,
                editorClassName,
                aiGeneratedMessage !== null ? 'blur-sm' : '',
              )}
            >
              <EditorContent editor={editor} className="w-full max-w-full overflow-x-auto" />
              {includeSignature && !signatureReady && (
                <div
                  role="status"
                  className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs"
                >
                  <span>
                    {settingsQuery.isError ||
                    connectionsQuery.isError ||
                    settings?.settingsReadError
                      ? 'Could not load your signature. Your draft is still here.'
                      : 'Loading your signature…'}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      void settingsQuery.refetch();
                      void connectionsQuery.refetch();
                    }}
                  >
                    Retry signature
                  </Button>
                </div>
              )}
              {includeSignature &&
                signatureReady &&
                (accountSignature || settings?.settings.todusSignature) && (
                  <div
                    aria-label="Email signature preview"
                    className="border-border/50 mt-4 border-t pt-3 text-sm"
                  >
                    {accountSignature && <p className="whitespace-pre-wrap">{accountSignature}</p>}
                    {settings?.settings.todusSignature && (
                      <p className="text-muted-foreground mt-2 text-xs">Sent via Todus</p>
                    )}
                  </div>
                )}
            </div>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="flex w-full shrink-0 flex-wrap items-end justify-between gap-2 self-stretch rounded-b-2xl bg-[#FFFFFF] px-3 py-3 outline-white/5 dark:bg-[#202020]">
          <div className="flex min-w-0 flex-1 flex-col items-start justify-start gap-2">
            {toggleToolbar && <Toolbar editor={editor} />}
            <div className="flex flex-wrap items-center justify-start gap-2">
              <Button
                size={'xs'}
                onClick={handleSend}
                // Disabled while a send is in flight, while settings are still
                // resolving, when the user has scheduled an invalid time, and
                // when the device is offline (matches iOS behaviour; Send is
                // never tappable without connectivity).
                disabled={
                  isLoading ||
                  settingsLoading ||
                  !isScheduleValid ||
                  !isOnline ||
                  (includeSignature && !signatureReady)
                }
                aria-label={
                  !isOnline ? 'Offline. Connect to send' : isLoading ? 'Sending' : 'Send message'
                }
              >
                <div className="flex items-center justify-center">
                  {isLoading ? (
                    // Spinner + label so the button reads as actively working
                    // instead of merely greyed out.
                    <div className="flex items-center gap-1.5 text-sm leading-none text-white dark:text-black">
                      <Loader className="h-3.5 w-3.5 animate-spin" />
                      <span>Sending…</span>
                    </div>
                  ) : (
                    <div className="text-center text-sm leading-none text-white dark:text-black">
                      <span>Send </span>
                    </div>
                  )}
                </div>
                {!isLoading && (
                  <div className="flex h-5 items-center justify-center gap-1 rounded-sm bg-white/10 px-1 dark:bg-black/10">
                    <Command className="h-3.5 w-3.5 text-white dark:text-black" />
                    <CurvedArrow className="mt-1.5 h-4 w-4 fill-white dark:fill-black" />
                  </div>
                )}
              </Button>
              <ScheduleSendPicker
                value={scheduleAt}
                onChange={handleScheduleChange}
                onValidityChange={handleScheduleValidityChange}
              />
              <Button
                variant={'secondary'}
                size={'xs'}
                onClick={() => fileInputRef.current?.click()}
                className="bg-background cursor-pointer border transition-colors hover:bg-gray-50 dark:hover:bg-[#404040]"
              >
                <Plus className="h-3 w-3 fill-[#9A9A9A]" />
                <span className="hidden px-0.5 text-sm md:block">Add</span>
              </Button>
              <AvailabilityButton editor={editor} />
              <TemplateButton
                editor={editor}
                open={isTemplateMenuOpen}
                onOpenChange={setIsTemplateMenuOpen}
                subject={subjectInput}
                setSubject={(value) => setValue('subject', value)}
                to={toEmails}
                cc={ccEmails ?? []}
                bcc={bccEmails ?? []}
                setRecipients={(field, val) => setValue(field, val)}
              />
              <Button
                type="button"
                variant={'secondary'}
                size={'xs'}
                className="bg-background cursor-pointer border transition-colors hover:bg-gray-50 dark:hover:bg-[#404040]"
                onClick={() => {
                  setDidOverrideSignature(true);
                  setIncludeSignature((current) => !current);
                }}
              >
                Signature {includeSignature ? 'on' : 'off'}
              </Button>
              <Input
                type="file"
                id="attachment-input"
                className="hidden"
                onChange={async (event) => {
                  const fileList = event.target.files;
                  if (fileList) {
                    await handleAttachment(Array.from(fileList));
                  }
                }}
                multiple
                accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"
                ref={fileInputRef}
                style={{ zIndex: 100 }}
              />
              {attachments && attachments.length > 0 && (
                <Popover modal={true}>
                  <PopoverTrigger asChild>
                    <button
                      className="focus-visible:ring-ring flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E7E7E7] bg-white/5 px-2 py-1 text-sm hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 dark:border-[#2B2B2B]"
                      aria-label={`View ${attachments.length} attached ${pluralize('file', attachments.length)}`}
                    >
                      <Paperclip className="h-3.5 w-3.5 text-[#9A9A9A]" />
                      <span className="font-medium">{attachments.length}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    className="z-100 w-[340px] rounded-lg p-0 shadow-lg dark:bg-[#202020]"
                    align="start"
                    sideOffset={6}
                  >
                    <div className="flex flex-col">
                      <div className="border-b border-[#E7E7E7] p-3 dark:border-[#2B2B2B]">
                        <h4 className="text-sm font-semibold text-black dark:text-white/90">
                          Attachments
                        </h4>
                        <p className="text-muted-foreground text-xs dark:text-[#9B9B9B]">
                          {pluralize('file', attachments.length, true)}
                        </p>
                      </div>

                      <div className="border-b border-[#E7E7E7] p-3 dark:border-[#2B2B2B]">
                        <ImageCompressionSettings
                          quality={imageQuality}
                          onQualityChange={handleQualityChange}
                          className="border-0 shadow-none"
                        />
                      </div>

                      <div className="max-h-[250px] flex-1 space-y-0.5 overflow-y-auto p-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        {attachments.map((file: File, index: number) => {
                          const nameParts = file.name.split('.');
                          const extension = nameParts.length > 1 ? nameParts.pop() : undefined;
                          const nameWithoutExt = nameParts.join('.');
                          const maxNameLength = 22;
                          const truncatedName =
                            nameWithoutExt.length > maxNameLength
                              ? `${nameWithoutExt.slice(0, maxNameLength)}…`
                              : nameWithoutExt;
                          return (
                            <div
                              key={file.name + index}
                              className="group flex items-center justify-between gap-3 rounded-md px-1.5 py-1.5 hover:bg-black/5 dark:hover:bg-white/10"
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-3">
                                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-[#F0F0F0] dark:bg-[#2C2C2C]">
                                  {file.type.startsWith('image/') ? (
                                    <img
                                      src={URL.createObjectURL(file)}
                                      alt={file.name}
                                      className="h-full w-full rounded object-cover"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <span className="text-sm" aria-hidden="true">
                                      {file.type.includes('pdf')
                                        ? '📄'
                                        : file.type.includes('excel') ||
                                            file.type.includes('spreadsheetml')
                                          ? '📊'
                                          : file.type.includes('word') ||
                                              file.type.includes('wordprocessingml')
                                            ? '📝'
                                            : '📎'}
                                    </span>
                                  )}
                                </div>
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <p
                                    className="flex items-baseline text-sm text-black dark:text-white/90"
                                    title={file.name}
                                  >
                                    <span className="truncate">{truncatedName}</span>
                                    {extension && (
                                      <span className="ml-0.5 shrink-0 text-[10px] text-[#8C8C8C] dark:text-[#9A9A9A]">
                                        .{extension}
                                      </span>
                                    )}
                                  </p>
                                  <p className="text-muted-foreground text-xs dark:text-[#9B9B9B]">
                                    {formatFileSize(file.size)}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={async (e: React.MouseEvent<HTMLButtonElement>) => {
                                  e.preventDefault();
                                  e.stopPropagation();

                                  try {
                                    await removeAttachment(index);
                                  } catch (error) {
                                    console.error('Failed to remove attachment:', error);
                                    toast.error('Failed to remove attachment');
                                  }
                                }}
                                className="focus-visible:ring-ring ml-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2"
                                aria-label={`Remove ${file.name}`}
                              >
                                <XIcon className="text-muted-foreground h-3.5 w-3.5 hover:text-black dark:text-[#9B9B9B] dark:hover:text-white" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      tabIndex={-1}
                      variant="ghost"
                      size="icon"
                      onClick={() => setToggleToolbar(!toggleToolbar)}
                      className={`h-auto w-auto rounded p-1.5 ${toggleToolbar ? 'bg-muted' : 'bg-background'} cursor-pointer border transition-colors hover:bg-gray-50 dark:hover:bg-[#404040]`}
                    >
                      <Type className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Formatting options</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <DraftSaveStatus
                isSaving={isSavingDraft}
                hasUnsavedChanges={hasUnsavedChanges}
                lastSavedAt={lastSavedAt}
                saveFailed={failedSaveRevision !== null}
              />
              {failedSaveRevision !== null && hasUnsavedChanges && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={
                    !isOnline ||
                    isSavingDraft ||
                    isLoading ||
                    aiIsLoading ||
                    isGeneratingSubject ||
                    aiGeneratedMessage !== null
                  }
                  onClick={() => void saveDraft()}
                >
                  Retry save
                </Button>
              )}
            </div>
          </div>
          <div className="flex items-start justify-start gap-2">
            <div className="relative">
              <AnimatePresence>
                {aiGeneratedMessage !== null ? (
                  <ContentPreview
                    content={aiGeneratedMessage}
                    onAccept={() => {
                      editor.commands.setContent({
                        type: 'doc',
                        content: aiGeneratedMessage.split(/\r?\n/).map((line) => {
                          return {
                            type: 'paragraph',
                            content: line.trim().length === 0 ? [] : [{ type: 'text', text: line }],
                          };
                        }),
                      });
                      setAiGeneratedMessage(null);
                    }}
                    onReject={() => {
                      setAiGeneratedMessage(null);
                    }}
                  />
                ) : null}
              </AnimatePresence>
              <Button
                size={'xs'}
                variant={'ghost'}
                className="cursor-pointer border border-[#8B5CF6]"
                onClick={async () => {
                  if (!subjectInput.trim()) {
                    await handleGenerateSubject();
                  }
                  setAiGeneratedMessage(null);
                  await handleAiGenerate();
                }}
                disabled={isLoading || aiIsLoading || messageLength < 1}
              >
                <div className="flex items-center justify-center gap-2.5 pl-0.5">
                  <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
                    {aiIsLoading ? (
                      <Loader className="h-3.5 w-3.5 animate-spin fill-black dark:fill-white" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 fill-black dark:fill-white" />
                    )}
                  </div>
                  <div className="hidden text-center text-sm leading-none text-black md:block dark:text-white">
                    Generate
                  </div>
                </div>
              </Button>
            </div>
          </div>
        </div>

        <Dialog open={showLeaveConfirmation} onOpenChange={setShowLeaveConfirmation}>
          <DialogContent showOverlay className="z-99999 sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>Save this draft?</DialogTitle>
              <DialogDescription>
                Save your changes before closing, or discard changes since the last save.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="mt-2">
              <Button variant="outline" onClick={cancelLeave} className="cursor-pointer">
                Keep editing
              </Button>
              <Button variant="ghost" onClick={confirmLeave} disabled={isSavingDraft}>
                Discard changes
              </Button>
              <Button
                onClick={() => void saveAndClose()}
                disabled={isSavingDraft || aiIsLoading || isGeneratingSubject}
              >
                {isSavingDraft ? 'Saving…' : 'Save and close'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={showAttachmentWarning} onOpenChange={setShowAttachmentWarning}>
          <DialogContent showOverlay className="z-99999 sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>Attachment Warning</DialogTitle>
              <DialogDescription>
                Looks like you mentioned an attachment in your message, but there are no files
                attached. Are you sure you want to send this email?
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="mt-2">
              <Button
                variant="outline"
                onClick={() => {
                  setShowAttachmentWarning(false);
                }}
                className="cursor-pointer"
              >
                Recheck
              </Button>
              <Button
                onClick={() => {
                  setShowAttachmentWarning(false);
                  void proceedWithSend();
                }}
                className="cursor-pointer"
              >
                Send Anyway
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  },
);

const animations = {
  container: {
    initial: { width: 32, opacity: 0 },
    animate: (width: number) => ({
      width: width < 640 ? '200px' : '400px',
      opacity: 1,
      transition: {
        width: { type: 'spring', stiffness: 250, damping: 35 },
        opacity: { duration: 0.4 },
      },
    }),
    exit: {
      width: 32,
      opacity: 0,
      transition: {
        width: { type: 'spring', stiffness: 250, damping: 35 },
        opacity: { duration: 0.4 },
      },
    },
  },
  content: {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { delay: 0.15, duration: 0.4 } },
    exit: { opacity: 0, transition: { duration: 0.3 } },
  },
  input: {
    initial: { y: 10, opacity: 0 },
    animate: { y: 0, opacity: 1, transition: { delay: 0.3, duration: 0.4 } },
    exit: { y: 10, opacity: 0, transition: { duration: 0.3 } },
  },
  button: {
    initial: { opacity: 0, scale: 0.8 },
    animate: { opacity: 1, scale: 1, transition: { delay: 0.4, duration: 0.3 } },
    exit: { opacity: 0, scale: 0.8, transition: { duration: 0.2 } },
  },
  card: {
    initial: { opacity: 0, y: 10, scale: 0.95 },
    animate: { opacity: 1, y: -10, scale: 1, transition: { duration: 0.3 } },
    exit: { opacity: 0, y: 10, scale: 0.95, transition: { duration: 0.2 } },
  },
};

const ContentPreview = ({
  content,
  onAccept,
  onReject,
}: {
  content: string;
  onAccept?: (value: string) => void | Promise<void>;
  onReject?: () => void | Promise<void>;
}) => (
  <motion.div
    variants={animations.card}
    initial="initial"
    animate="animate"
    exit="exit"
    className="dark:bg-subtleBlack absolute bottom-full right-0 z-30 z-50 w-[400px] overflow-hidden rounded-xl border bg-white p-1 shadow-md"
  >
    <div
      className="max-h-60 min-h-[150px] overflow-auto rounded-md p-1 text-sm"
      style={{
        scrollbarGutter: 'stable',
      }}
    >
      {content.split('\n').map((line, i) => {
        return (
          <TextEffect
            per="char"
            preset="blur"
            as="div"
            className="whitespace-pre-wrap"
            speedReveal={3}
            key={i}
          >
            {line}
          </TextEffect>
        );
      })}
    </div>
    <div className="flex justify-end gap-2 p-2">
      <button
        className="flex h-7 cursor-pointer items-center gap-0.5 overflow-hidden rounded-md border bg-red-700 px-1.5 text-sm shadow-sm transition-colors hover:bg-red-800 dark:border-none"
        onClick={async () => {
          if (onReject) {
            await onReject();
          }
        }}
      >
        <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
          <XIcon className="h-3.5 w-3.5" />
        </div>
        <span>Reject</span>
      </button>
      <button
        className="flex h-7 cursor-pointer items-center gap-0.5 overflow-hidden rounded-md border bg-green-700 px-1.5 text-sm shadow-sm transition-colors hover:bg-green-800 dark:border-none"
        onClick={async () => {
          if (onAccept) {
            await onAccept(content);
          }
        }}
      >
        <div className="flex h-5 items-center justify-center gap-1 rounded-sm">
          <Check className="h-3.5 w-3.5" />
        </div>
        <span>Accept</span>
      </button>
    </div>
  </motion.div>
);

function DraftSaveStatus({
  isSaving,
  hasUnsavedChanges,
  lastSavedAt,
  saveFailed,
}: {
  isSaving: boolean;
  hasUnsavedChanges: boolean;
  lastSavedAt: number | null;
  saveFailed: boolean;
}) {
  if (!isSaving && lastSavedAt === null && !hasUnsavedChanges) return null;

  let label: string;
  let busy = false;
  if (isSaving) {
    label = 'Saving draft…';
    busy = true;
  } else if (hasUnsavedChanges) {
    label = saveFailed ? 'Draft not saved' : 'Unsaved changes';
  } else if (lastSavedAt !== null) {
    label = 'Draft saved';
  } else {
    return null;
  }

  return (
    <span
      role="status"
      aria-live="polite"
      className="text-muted-foreground inline-flex items-center gap-1.5 px-1 text-[11px] leading-none"
    >
      {busy ? (
        <Loader className="h-3 w-3 animate-spin" />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            hasUnsavedChanges ? 'bg-amber-500' : 'bg-emerald-500',
          )}
        />
      )}
      <span>{label}</span>
    </span>
  );
}
