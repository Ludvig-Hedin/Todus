import {
  deleteActiveConnection,
  FatalErrors,
  findHtmlBody,
  fromBase64Url,
  fromBinary,
  getSimpleLoginSender,
  sanitizeContext,
  StandardizedError,
} from './utils';
import { mapGoogleLabelColor, mapToGoogleLabelColor } from './google-label-color-map';
import { inlineImageDataUrl, MAX_INLINE_IMAGE_BYTES } from '../inline-email-image';
import { parseAddressList, parseFrom, wasSentWithTLS } from '../email-utils';
import { parseAddressList as parseRawAddressList } from 'email-addresses';
import type { IOutgoingMessage, Label, ParsedMessage } from '../../types';
import type { MailManager, ManagerConfig, ParsedDraft } from './types';
import { sanitizeTipTapHtml } from '../sanitize-tip-tap-html';
import { type gmail_v1, gmail } from '@googleapis/gmail';
import { OAuth2Client } from 'google-auth-library';
import type { CreateDraftData } from '../schemas';
import { createMimeMessage } from 'mimetext';
import { people } from '@googleapis/people';
import { cleanSearchValue } from '../utils';
import * as cheerio from 'cheerio';
import { env } from '../../env';
import { Effect } from 'effect';
import * as he from 'he';

// Drafts must reject invalid recipients instead of substituting the reader's fallback sender.
function draftAddresses(value: string) {
  if (!value.trim()) return [];
  const parsed = parseRawAddressList(value);
  if (!parsed) throw new Error('A draft recipient could not be read. Check the email addresses.');
  return parsed
    .flatMap((entry) => (entry.type === 'group' ? entry.addresses : [entry]))
    .map((entry) => {
      if (!entry.address) throw new Error('A draft recipient is missing an email address.');
      return { addr: entry.address, name: entry.name || undefined };
    });
}

export class GoogleMailManager implements MailManager {
  private auth;
  private gmail;

  private labelIdCache: Record<string, string> = {};

  private readonly systemLabelIds = new Set<string>([
    'INBOX',
    'TRASH',
    'SPAM',
    'DRAFT',
    'SENT',
    'STARRED',
    'UNREAD',
    'IMPORTANT',
    'CATEGORY_PERSONAL',
    'CATEGORY_SOCIAL',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS',
    'CATEGORY_PROMOTIONS',
    'MUTED',
  ]);

  constructor(public config: ManagerConfig) {
    this.auth = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);

    if (config.auth)
      this.auth.setCredentials({
        refresh_token: config.auth.refreshToken,
        scope: this.getScope(),
      });

    this.gmail = gmail({ version: 'v1', auth: this.auth });
  }
  public getScope(): string {
    return [
      'https://mail.google.com/',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/contacts.readonly',
      'https://www.googleapis.com/auth/contacts.other.readonly',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
      // Calendar read+write — required for Google Calendar event sync and event mutations
      'https://www.googleapis.com/auth/calendar',
    ].join(' ');
  }
  public async listHistory<T>(historyId: string): Promise<{ history: T[]; historyId: string }> {
    return this.withErrorHandler(
      'listHistory',
      async () => {
        const history: gmail_v1.Schema$History[] = [];
        const tokens = new Set<string>();
        let pageToken: string | undefined;
        let nextHistoryId = historyId;
        for (let page = 0; page < 100; page++) {
          const response = await this.gmail.users.history.list({
            userId: 'me', startHistoryId: historyId, pageToken, maxResults: 500,
          });
          history.push(...(response.data.history ?? []));
          nextHistoryId = response.data.historyId ?? nextHistoryId;
          const next = response.data.nextPageToken;
          if (!next) return { history: history as T[], historyId: nextHistoryId };
          if (tokens.has(next)) throw new Error('Gmail history repeated a page token. Retry sync.');
          tokens.add(next);
          pageToken = next;
        }
        throw Object.assign(new Error('Gmail history requires a full sync.'), {
          code: 'HISTORY_TOO_LARGE',
        });
      },
      { historyId },
    );
  }
  public async getSyncHistoryId() {
    const response = await this.gmail.users.getProfile({ userId: 'me' });
    if (!response.data.historyId) throw new Error('Gmail did not return a sync checkpoint.');
    return response.data.historyId;
  }

  public async listSyncThreads(pageToken?: string) {
    const response = await this.gmail.users.threads.list({
      userId: 'me', includeSpamTrash: true, maxResults: 100, pageToken,
    });
    return {
      ids: (response.data.threads ?? []).map((thread) => thread.id).filter((id): id is string => !!id),
      nextPageToken: response.data.nextPageToken ?? null,
    };
  }

  public async getAttachment(messageId: string, attachmentId: string, requireData = false) {
    return this.withErrorHandler(
      'getAttachment',
      async () => {
        const response = await this.gmail.users.messages.attachments.get({
          userId: 'me',
          messageId,
          id: attachmentId,
        });

        if (requireData && typeof response.data.data !== 'string') {
          throw new Error('Draft attachment data is unavailable. Try loading the draft again.');
        }
        const attachmentData = response.data.data || '';

        const base64 = fromBase64Url(attachmentData);

        return base64;
      },
      { messageId, attachmentId },
    );
  }

  public async getMessageAttachments(messageId: string) {
    return this.withErrorHandler(
      'getMessageAttachments',
      async () => {
        const res = await this.gmail.users.messages.get({
          userId: 'me',
          id: messageId,
        });
        const attachmentParts = this.findAttachments(res.data.payload ? [res.data.payload] : []);

        const attachments = await Promise.all(
          attachmentParts.map(async (part, index) => {
            const attachmentId = part.body?.attachmentId;
            const embeddedData = part.body?.data;
            const size = part.body?.size;
            if (typeof size !== 'number' || size < 0) {
              throw new Error('An attachment has no valid size. Retry the download.');
            }
            const body = typeof embeddedData === 'string'
              ? fromBase64Url(embeddedData)
              : size === 0 ? ''
                : attachmentId
                  ? await this.getAttachment(messageId, attachmentId, true)
                  : undefined;
            if (
              body === undefined ||
              !/^[A-Za-z0-9+/]*={0,2}$/.test(body) ||
              body.replace(/=+$/, '').length % 4 === 1 ||
              Buffer.from(body, 'base64').length !== size
            ) {
              throw new Error('An attachment could not be downloaded in full. Retry the download.');
            }
            return {
              filename: part.filename || '',
              mimeType: part.mimeType || '',
              size,
              attachmentId: this.attachmentPartId(messageId, part, index),
              headers: part.headers?.map((header) => ({
                name: header.name ?? '', value: header.value ?? '',
              })) ?? [],
              body,
            };
          }),
        );

        return attachments;
      },
      { messageId },
    );
  }
  public getEmailAliases() {
    return this.withErrorHandler('getEmailAliases', async () => {
      const profile = await this.gmail.users.getProfile({
        userId: 'me',
      });

      const primaryEmail = profile.data.emailAddress || '';
      const aliases: { email: string; name?: string; primary?: boolean }[] = [
        { email: primaryEmail, primary: true },
      ];

      const settings = await this.gmail.users.settings.sendAs.list({
        userId: 'me',
      });

      if (settings.data.sendAs) {
        settings.data.sendAs.forEach((alias) => {
          if (alias.isPrimary && alias.sendAsEmail === primaryEmail) {
            return;
          }

          aliases.push({
            email: alias.sendAsEmail || '',
            name: alias.displayName || undefined,
            primary: alias.isPrimary || false,
          });
        });
      }

      return aliases;
    });
  }
  public markAsRead(threadIds: string[]) {
    return this.withErrorHandler(
      'markAsRead',
      async () => {
        const finalIds = (
          await Promise.all(
            threadIds.map(async (id) => {
              const threadMetadata = await this.getThreadMetadata(id);
              return threadMetadata.messages
                .filter((msg) => msg.labelIds && msg.labelIds.includes('UNREAD'))
                .map((msg) => msg.id);
            }),
          ).then((idArrays) => [...new Set(idArrays.flat())])
        ).filter((id): id is string => id !== undefined);

        await this.modifyThreadLabels(finalIds, { removeLabelIds: ['UNREAD'] });
      },
      { threadIds },
    );
  }
  public markAsUnread(threadIds: string[]) {
    return this.withErrorHandler(
      'markAsUnread',
      async () => {
        const finalIds = (
          await Promise.all(
            threadIds.map(async (id) => {
              const threadMetadata = await this.getThreadMetadata(id);
              return threadMetadata.messages
                .filter((msg) => msg.labelIds && !msg.labelIds.includes('UNREAD'))
                .map((msg) => msg.id);
            }),
          ).then((idArrays) => [...new Set(idArrays.flat())])
        ).filter((id): id is string => id !== undefined);
        await this.modifyThreadLabels(finalIds, { addLabelIds: ['UNREAD'] });
      },
      { threadIds },
    );
  }
  public getUserInfo() {
    return this.withErrorHandler(
      'getUserInfo',
      async () => {
        const res = await people({ version: 'v1', auth: this.auth }).people.get({
          resourceName: 'people/me',
          personFields: 'names,photos,emailAddresses',
        });
        return {
          address: res.data.emailAddresses?.[0]?.value ?? '',
          name: res.data.names?.[0]?.displayName ?? '',
          photo: res.data.photos?.[0]?.url ?? '',
        };
      },
      {},
    );
  }
  public getTokens<T>(code: string) {
    return this.withErrorHandler(
      'getTokens',
      async () => {
        const { tokens } = await this.auth.getToken(code);
        return { tokens } as T;
      },
      { code },
    );
  }
  public count() {
    return this.withErrorHandler(
      'count',
      async () => {
        type LabelCount = { label: string; count: number };

        const getUserLabelsEffect = Effect.tryPromise({
          try: () => this.gmail.users.labels.list({ userId: 'me' }),
          catch: (error) => ({ _tag: 'LabelListFailed' as const, error }),
        });

        const getArchiveCountEffect = Effect.tryPromise({
          try: () =>
            this.gmail.users.threads.list({
              userId: 'me',
              q: 'in:archive',
              maxResults: 1,
            }),
          catch: (error) => ({ _tag: 'ArchiveFetchFailed' as const, error }),
        });

        const processLabelEffect = (label: any) =>
          Effect.tryPromise({
            try: () =>
              this.gmail.users.labels.get({
                userId: 'me',
                id: label.id ?? undefined,
              }),
            catch: (error) => ({ _tag: 'LabelFetchFailed' as const, error, labelId: label.id }),
          }).pipe(
            Effect.map((res) => {
              if ('_tag' in res) return null;

              let labelName = (res.data.name ?? res.data.id ?? '').toLowerCase();
              if (labelName === 'draft') {
                labelName = 'drafts';
              }
              const isTotalLabel = labelName === 'drafts' || labelName === 'sent';
              return {
                label: labelName,
                count: Number(isTotalLabel ? res.data.threadsTotal : res.data.threadsUnread),
              };
            }),
          );

        const mainEffect = Effect.gen(function* () {
          // Fetch user labels and archive count concurrently
          const [userLabelsResult, archiveResult] = yield* Effect.all(
            [getUserLabelsEffect, getArchiveCountEffect],
            { concurrency: 'unbounded' },
          );

          // Handle label list failure
          if ('_tag' in userLabelsResult && userLabelsResult._tag === 'LabelListFailed') {
            return [];
          }

          const labels = userLabelsResult.data.labels || [];
          if (labels.length === 0) {
            return [];
          }

          // Process all labels concurrently
          const labelEffects = labels.map(processLabelEffect);
          const labelResults = yield* Effect.all(labelEffects, { concurrency: 'unbounded' });

          // Filter and collect results
          const mapped: LabelCount[] = labelResults.filter(
            (item): item is LabelCount => item !== null,
          );

          // Add archive count if successful
          if (!('_tag' in archiveResult)) {
            mapped.push({
              label: 'archive',
              count: Number(archiveResult.data.resultSizeEstimate ?? 0),
            });
          }

          return mapped;
        });

        return await Effect.runPromise(mainEffect);
      },
      { email: this.config.auth?.email },
    );
  }

  private getQuotaUser() {
    return this.config.auth?.email ? `${this.config.auth.email}-${env.NODE_ENV}` : undefined;
  }
  public list(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string;
  }) {
    const { folder, query: q, maxResults = 100, labelIds: _labelIds = [], pageToken } = params;
    return this.withErrorHandler(
      'list',
      async () => {
        const { folder: normalizedFolder, q: normalizedQ } = this.normalizeSearch(folder, q ?? '');
        const labelIds = [..._labelIds];
        if (normalizedFolder) labelIds.push(normalizedFolder.toUpperCase());

        const res = await this.gmail.users.threads.list({
          userId: 'me',
          q: normalizedQ ? normalizedQ : undefined,
          labelIds: folder === 'inbox' ? labelIds : [],
          maxResults,
          pageToken: pageToken ? pageToken : undefined,
          quotaUser: this.getQuotaUser(),
        });

        const threads = res.data.threads ?? [];

        return {
          threads: threads
            .filter((thread) => typeof thread.id === 'string')
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
            .map((thread) => ({
              id: thread.id!,
              historyId: thread.historyId ?? null,
              $raw: thread,
            })),
          nextPageToken: res.data.nextPageToken ?? null,
        };
      },
      { folder, q, maxResults, _labelIds, pageToken, email: this.config.auth?.email },
    );
  }
  public get(id: string) {
    return this.withErrorHandler(
      'get',
      async () => {
        const res = await this.gmail.users.threads.get({
          userId: 'me',
          id,
          format: 'full',
          quotaUser: this.getQuotaUser(),
        });

        if (!res.data.messages)
          return {
            messages: [],
            latest: undefined,
            hasUnread: false,
            totalReplies: 0,
            labels: [],
          };
        let hasUnread = false;
        const labels = new Set<string>();
        const inlineBudget = { bytes: 4 * MAX_INLINE_IMAGE_BYTES, images: 40 };
        const attachmentSlots = Array.from({ length: 4 }, () => Promise.resolve());
        let attachmentSlot = 0;
        const fetchInlineAttachment = (messageId: string, attachmentId: string) => {
          const slot = attachmentSlot++ % attachmentSlots.length;
          const work = (attachmentSlots[slot] ?? Promise.resolve()).then(() =>
            this.getAttachment(messageId, attachmentId),
          );
          attachmentSlots[slot] = work.then(
            () => undefined,
            () => undefined,
          );
          return work;
        };
        const messages: ParsedMessage[] = await Promise.all(
          res.data.messages.map(async (message) => {
            const bodyData =
              message.payload?.body?.data ||
              (message.payload?.parts ? findHtmlBody(message.payload.parts) : '') ||
              message.payload?.parts?.[0]?.body?.data ||
              '';

            const decodedBody = bodyData
              ? he
                  .decode(fromBinary(bodyData))
                  .replace(/<[^>]*>/g, '')
                  .trim() === fromBinary(bodyData).trim()
                ? he.decode(fromBinary(bodyData).replace(/\n/g, '<br>'))
                : he.decode(fromBinary(bodyData))
              : '';

            const processedBody = await this.resolveInlineImages(
              message.payload,
              message.id,
              decodedBody,
              inlineBudget,
              fetchInlineAttachment,
            );

            const parsedData = this.parse(message);
            if (parsedData.tags) {
              parsedData.tags.forEach((tag) => {
                if (tag.id) {
                  if (labels.has(tag.id)) return;
                  labels.add(tag.id);
                }
              });
            }

            // Only store attachment metadata, not the actual attachment data
            const attachmentParts = this.findAttachments(message.payload ? [message.payload] : []);

            const attachments = attachmentParts.map((part, index) => ({
              filename: part.filename || '',
              mimeType: part.mimeType || '',
              size: Number(part.body?.size || 0),
              attachmentId: this.attachmentPartId(message.id ?? '', part, index),
              headers:
                part.headers?.map((h) => ({
                  name: h.name ?? '',
                  value: h.value ?? '',
                })) ?? [],
              body: '', // Empty body - fetch on demand with getMessageAttachments
            }));

            const fullEmailData = {
              ...parsedData,
              body: '',
              processedHtml: '',
              blobUrl: '',
              decodedBody: processedBody,
              attachments,
            };

            if (fullEmailData.unread) hasUnread = true;

            return fullEmailData;
          }),
        );

        return {
          labels: Array.from(labels).map((id) => ({ id, name: id })),
          messages,
          latest: messages.findLast((e) => e.isDraft !== true),
          hasUnread,
          totalReplies: messages.filter((e) => !e.isDraft).length,
        };
      },
      { id, email: this.config.auth?.email },
    );
  }
  public create(data: IOutgoingMessage) {
    return this.withErrorHandler(
      'create',
      async () => {
        const { raw } = await this.parseOutgoing(data);
        const res = await this.gmail.users.messages.send({
          userId: 'me',
          requestBody: {
            raw,
            threadId: data.threadId,
          },
        });
        return res.data;
      },
      { data, email: this.config.auth?.email },
    );
  }
  public delete(id: string) {
    return this.withErrorHandler(
      'delete',
      async () => {
        const res = await this.gmail.users.messages.delete({ userId: 'me', id });
        return res.data;
      },
      { id },
    );
  }
  public deleteThread(id: string): Promise<void> {
    return this.withErrorHandler(
      'deleteThread',
      async () => {
        try {
          await this.gmail.users.threads.delete({
            userId: 'me',
            id,
            quotaUser: this.getQuotaUser(),
          });
        } catch (error) {
          // A repeat request can finish local cleanup after Gmail already deleted the thread.
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            String(error.code) === '404'
          )
            return;
          throw error;
        }
      },
      { id },
    );
  }
  public normalizeIds(ids: string[]) {
    return this.withSyncErrorHandler(
      'normalizeIds',
      () => {
        const threadIds: string[] = ids.map((id) =>
          id.startsWith('thread:') ? id.substring(7) : id,
        );
        return { threadIds };
      },
      { ids },
    );
  }
  public modifyLabels(
    threadIds: string[],
    addOrOptions: { addLabels: string[]; removeLabels: string[] } | string[],
    maybeRemove?: string[],
  ) {
    const options = Array.isArray(addOrOptions)
      ? { addLabels: addOrOptions as string[], removeLabels: maybeRemove ?? [] }
      : addOrOptions;
    return this.withErrorHandler(
      'modifyLabels',
      async () => {
        const addLabelIds = await Promise.all(
          (options.addLabels || []).map((lbl) => this.resolveLabelId(lbl)),
        );
        const removeLabelIds = await Promise.all(
          (options.removeLabels || []).map((lbl) => this.resolveLabelId(lbl)),
        );

        await this.modifyThreadLabels(threadIds, {
          addLabelIds,
          removeLabelIds,
        });
      },
      { threadIds, options },
    );
  }
  public sendDraft(draftId: string, data: IOutgoingMessage) {
    return this.withErrorHandler(
      'sendDraft',
      async () => {
        const { raw } = await this.parseOutgoing(data);
        await this.gmail.users.drafts.send({
          userId: 'me',
          requestBody: {
            id: draftId,
            message: {
              raw,
              id: draftId,
            },
          },
        });
      },
      { draftId, data },
    );
  }
  public deleteDraft(draftId: string) {
    return this.withErrorHandler(
      'deleteDraft',
      async () => {
        await this.gmail.users.drafts.delete({
          userId: 'me',
          id: draftId,
          quotaUser: this.getQuotaUser(),
        });
      },
      { draftId },
    );
  }
  public getDraft(draftId: string) {
    return this.withErrorHandler(
      'getDraft',
      async () => {
        const res = await this.gmail.users.drafts.get({
          userId: 'me',
          id: draftId,
          format: 'full',
        });

        if (!res.data) {
          throw new Error('Draft not found');
        }

        const parsedDraft = await this.parseDraft(res.data);
        if (!parsedDraft) {
          throw new Error('Failed to parse draft');
        }

        return parsedDraft;
      },
      { draftId },
    );
  }
  public listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }) {
    const { q, maxResults = 20, pageToken } = params;
    return this.withErrorHandler(
      'listDrafts',
      async () => {
        const { q: normalizedQ } = this.normalizeSearch('draft', q ?? '');
        const res = await this.gmail.users.drafts.list({
          userId: 'me',
          q: normalizedQ ? normalizedQ : undefined,
          maxResults,
          pageToken: pageToken ? pageToken : undefined,
        });

        const drafts = await Promise.all(
          (res.data.drafts || []).map(async (draft) => {
            if (!draft.id) throw new Error('A draft is missing its provider ID.');
            const msg = await this.gmail.users.drafts.get({
              userId: 'me',
              id: draft.id,
              format: 'full',
            });
            const message = msg.data.message;
            if (!message?.id) throw new Error('A draft message could not be loaded.');

            const parsed = this.parse(message);
            const headers = message.payload?.headers || [];
            const date = headers.find((h) => h.name?.toLowerCase() === 'date')?.value;

            return {
              ...parsed,
              id: draft.id,
              threadId: message.threadId,
              draftMessageId: message.id,
              receivedOn: date || new Date().toISOString(),
            };
          }),
        );

        const sortedDrafts = [...drafts].sort((a, b) => {
          const dateA = new Date(a?.receivedOn || new Date()).getTime();
          const dateB = new Date(b?.receivedOn || new Date()).getTime();
          return dateB - dateA;
        });

        return {
          threads: sortedDrafts.map((draft) => ({
            id: draft.id,
            historyId: draft.draftMessageId,
            $raw: draft,
          })),
          nextPageToken: res.data.nextPageToken ?? null,
        };
      },
      { q, maxResults, pageToken },
    );
  }
  public createDraft(data: CreateDraftData) {
    return this.withErrorHandler(
      'createDraft',
      async () => {
        const existing = data.id
          ? (
              await this.gmail.users.drafts.get({
                userId: 'me',
                id: data.id,
                format: 'full',
              })
            ).data.message
          : undefined;
        if (data.id && !existing) throw new Error('The original draft could not be loaded.');
        const existingHeader = (name: string) =>
          existing?.payload?.headers?.find((header) => header.name?.toLowerCase() === name)
            ?.value ?? undefined;
        const { html: message, inlineImages } = await sanitizeTipTapHtml(data.message);
        const msg = createMimeMessage();
        const sender = draftAddresses(
          data.fromEmail ?? existingHeader('from') ?? this.config.auth.email,
        );
        if (sender.length !== 1) throw new Error('Choose one sender for this draft.');
        msg.setSender(sender[0]!);
        const to = draftAddresses(data.to);
        const cc = draftAddresses(data.cc ?? '');
        const bcc = draftAddresses(data.bcc ?? '');
        if (to.length) msg.setTo(to);
        if (cc.length) msg.setCc(cc);
        if (bcc.length) msg.setBcc(bcc);
        for (const name of ['In-Reply-To', 'References'] as const) {
          const value = data.headers?.[name] ?? existingHeader(name.toLowerCase());
          if (value) msg.setHeader(name, value.replace(/\r?\n[ \t]+/g, ' '));
        }

        msg.setSubject(data.subject);
        msg.addMessage({
          contentType: 'text/html',
          data: message || '',
        });

        if (inlineImages.length > 0) {
          for (const image of inlineImages) {
            msg.addAttachment({
              inline: true,
              filename: `${image.cid}`,
              contentType: image.mimeType,
              data: image.data,
              headers: {
                'Content-ID': `<${image.cid}>`,
                'Content-Disposition': 'inline',
              },
            });
          }
        }

        if (data.attachments && data.attachments?.length > 0) {
          for (const attachment of data.attachments) {
            let base64Data: string | undefined;

            if (typeof (attachment as any)?.base64 === 'string') {
              base64Data = (attachment as any).base64;
            } else if (typeof (attachment as any)?.arrayBuffer === 'function') {
              const buffer = Buffer.from(await (attachment as any).arrayBuffer());
              base64Data = buffer.toString('base64');
            }

            if (base64Data === undefined) {
              throw new Error('A draft attachment could not be saved.');
            }

            msg.addAttachment({
              filename: attachment.name,
              contentType: attachment.type || 'application/octet-stream',
              data: base64Data,
            });
          }
        }

        const mimeMessage = msg.asRaw();
        const encodedMessage = Buffer.from(mimeMessage)
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');

        const requestBody = {
          message: {
            raw: encodedMessage,
            threadId: data.threadId ?? existing?.threadId,
          },
        };

        let res;

        if (data.id) {
          res = await this.gmail.users.drafts.update({
            userId: 'me',
            id: data.id,
            requestBody,
          });
        } else {
          res = await this.gmail.users.drafts.create({
            userId: 'me',
            requestBody,
          });
        }

        return res.data;
      },
      { data },
    );
  }
  public async getUserLabels() {
    const res = await this.gmail.users.labels.list({
      userId: 'me',
    });
    // wtf google, null values for EVERYTHING?
    return (
      res.data.labels?.map((label) => ({
        id: label.id ?? '',
        name: label.name ?? '',
        type: label.type ?? '',
        color: mapGoogleLabelColor({
          backgroundColor: label.color?.backgroundColor ?? '',
          textColor: label.color?.textColor ?? '',
        }),
      })) ?? []
    );
  }
  public async getLabel(labelId: string): Promise<Label> {
    const res = await this.gmail.users.labels.get({
      userId: 'me',
      id: labelId,
    });
    return {
      id: labelId,
      name: res.data.name ?? '',
      color: mapGoogleLabelColor({
        backgroundColor: res.data.color?.backgroundColor ?? '',
        textColor: res.data.color?.textColor ?? '',
      }),
      type: res.data.type ?? 'user',
    };
  }
  public async createLabel(label: {
    name: string;
    color?: { backgroundColor: string; textColor: string };
  }) {
    await this.gmail.users.labels.create({
      userId: 'me',
      requestBody: {
        name: label.name,
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
        color: label.color
          ? mapToGoogleLabelColor({
              backgroundColor: label.color.backgroundColor,
              textColor: label.color.textColor,
            })
          : undefined,
      },
    });
  }
  public async updateLabel(id: string, label: Label) {
    await this.gmail.users.labels.update({
      userId: 'me',
      id: id,
      requestBody: {
        name: label.name,
        color: label.color
          ? mapToGoogleLabelColor({
              backgroundColor: label.color.backgroundColor,
              textColor: label.color.textColor,
            })
          : undefined,
      },
    });
  }
  public async deleteLabel(id: string) {
    await this.gmail.users.labels.delete({
      userId: 'me',
      id: id,
    });
  }
  public async revokeToken(token: string) {
    if (!token) return false;
    try {
      await this.auth.revokeToken(token);
      return true;
    } catch (error: unknown) {
      console.error('Failed to revoke Google token:', (error as Error).message);
      return false;
    }
  }

  public deleteAllSpam() {
    return this.withErrorHandler(
      'deleteAllSpam',
      async () => {
        let totalDeleted = 0;
        let hasMoreSpam = true;
        let pageToken: string | number | null | undefined = undefined;

        while (hasMoreSpam) {
          const spamThreads = await this.list({
            folder: 'spam',
            maxResults: 500,
            pageToken: pageToken as string | undefined,
          });

          if (!spamThreads.threads || spamThreads.threads.length === 0) {
            hasMoreSpam = false;
            break;
          }

          const threadIds = spamThreads.threads.map((thread) => thread.id);
          await this.modifyLabels(threadIds, {
            addLabels: ['TRASH'],
            removeLabels: ['SPAM', 'INBOX'],
          });

          totalDeleted += threadIds.length;
          pageToken = spamThreads.nextPageToken;

          if (!pageToken) {
            hasMoreSpam = false;
          }
        }

        return {
          success: true,
          message: `Deleted ${totalDeleted} spam emails`,
          count: totalDeleted,
        };
      },
      { email: this.config.auth?.email },
    );
  }

  public getRawEmail(messageId: string) {
    return this.withErrorHandler(
      'getRawEmail',
      async () => {
        const res = await this.gmail.users.messages.get({
          userId: 'me',
          id: messageId,
          format: 'raw',
          quotaUser: this.config.auth?.email,
        });

        if (!res.data.raw) {
          throw new Error('No raw email data found');
        }

        const rawEmail = Buffer.from(res.data.raw, 'base64').toString('utf-8');
        return rawEmail;
      },
      { messageId, email: this.config.auth?.email },
    );
  }

  private async getThreadMetadata(threadId: string) {
    return this.withErrorHandler(
      'getThreadMetadata',
      async () => {
        const res = await this.gmail.users.threads.get({
          userId: 'me',
          id: threadId,
          format: 'metadata', // Fetch only metadata,
          quotaUser: this.getQuotaUser(),
        });
        // Process res.data.messages to extract id and labelIds
        return {
          messages:
            res.data.messages?.map((msg) => ({
              id: msg.id,
              labelIds: msg.labelIds,
            })) || [],
        };
      },
      { threadId, email: this.config.auth?.email },
    );
  }

  private async modifyThreadLabels(
    threadIds: string[],
    requestBody: gmail_v1.Schema$ModifyThreadRequest,
  ) {
    if (threadIds.length === 0) {
      return;
    }

    const chunkSize = 15;
    const delayBetweenChunks = 100;
    const allResults: Array<{
      threadId: string;
      status: 'fulfilled' | 'rejected';
      value?: unknown;
      reason?: unknown;
    }> = [];

    for (let i = 0; i < threadIds.length; i += chunkSize) {
      const chunk = threadIds.slice(i, i + chunkSize);

      const effects = chunk.map((threadId) =>
        Effect.tryPromise({
          try: async () => {
            const response = await this.gmail.users.threads.modify({
              userId: 'me',
              id: threadId,
              requestBody,
            });
            return { threadId, status: 'fulfilled' as const, value: response.data };
          },
          catch: (error: any) => {
            const errorMessage = error?.errors?.[0]?.message || error.message || error;
            return { threadId, status: 'rejected' as const, reason: { error: errorMessage } };
          },
        }),
      );

      const chunkResults = await Effect.runPromise(
        Effect.all(effects, { concurrency: 'unbounded' }),
      );
      allResults.push(...chunkResults);

      if (i + chunkSize < threadIds.length) {
        await new Promise((resolve) => setTimeout(resolve, delayBetweenChunks));
      }
    }

    const failures = allResults.filter((result) => result.status === 'rejected');
    if (failures.length > 0) {
      const failureReasons = failures.map((f) => ({ threadId: f.threadId, reason: f.reason }));
      const first = failureReasons[0];
      throw new Error(
        `Failed to modify labels for thread ${first.threadId}: ${JSON.stringify(first.reason)}`,
      );
    }
  }
  private normalizeSearch(folder: string, q: string) {
    if (folder !== 'inbox') {
      q = cleanSearchValue(q);

      if (folder === 'bin') {
        return { folder: undefined, q: `in:trash ${q}` };
      }
      if (folder === 'archive') {
        return { folder: undefined, q: `in:archive AND (${q})` };
      }
      if (folder === 'draft') {
        return { folder: undefined, q: `is:draft AND (${q})` };
      }

      if (folder === 'snoozed') {
        return { folder: undefined, q: `label:Snoozed AND (${q})` };
      }

      return { folder, q: folder.trim().length ? `in:${folder} ${q}` : q };
    }

    return { folder, q };
  }
  private parse({
    id,
    threadId,
    snippet,
    labelIds,
    payload,
  }: gmail_v1.Schema$Message): Omit<
    ParsedMessage,
    'body' | 'processedHtml' | 'blobUrl' | 'totalReplies'
  > {
    const receivedOn =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'date')?.value || 'Failed';

    // If there's a SimpleLogin Header, use it as the sender
    const simpleLoginSender = getSimpleLoginSender(payload);

    const sender =
      simpleLoginSender ||
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'from')?.value ||
      'Failed';
    const subject = payload?.headers?.find((h) => h.name?.toLowerCase() === 'subject')?.value || '';
    const references =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'references')?.value || '';
    const inReplyTo =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'in-reply-to')?.value || '';
    const messageId =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'message-id')?.value || '';
    const listUnsubscribe =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'list-unsubscribe')?.value ||
      undefined;
    const listUnsubscribePost =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'list-unsubscribe-post')?.value ||
      undefined;
    const replyTo =
      payload?.headers?.find((h) => h.name?.toLowerCase() === 'reply-to')?.value || undefined;
    const toHeaders =
      payload?.headers
        ?.filter((h) => h.name?.toLowerCase() === 'to')
        .map((h) => h.value)
        .filter((v) => typeof v === 'string') || [];
    const to = toHeaders.flatMap((to) => parseAddressList(to));

    const ccHeaders =
      payload?.headers
        ?.filter((h) => h.name?.toLowerCase() === 'cc')
        .map((h) => h.value)
        .filter((v) => typeof v === 'string') || [];

    const cc =
      ccHeaders.length > 0
        ? ccHeaders
            .filter((header) => header.trim().length > 0)
            .flatMap((header) => parseAddressList(header))
        : null;

    const receivedHeaders =
      payload?.headers
        ?.filter((header) => header.name?.toLowerCase() === 'received')
        .map((header) => header.value || '') || [];
    const hasTLSReport = payload?.headers?.some(
      (header) => header.name?.toLowerCase() === 'tls-report',
    );

    return {
      id: id || 'ERROR',
      bcc: [],
      threadId: threadId || '',
      title: snippet ? he.decode(snippet).trim() : 'ERROR',
      tls: wasSentWithTLS(receivedHeaders) || !!hasTLSReport,
      tags: labelIds?.map((l) => ({ id: l, name: l, type: 'user' })) || [],
      listUnsubscribe,
      listUnsubscribePost,
      replyTo,
      references,
      inReplyTo,
      sender: parseFrom(sender),
      unread: labelIds ? labelIds.includes('UNREAD') : false,
      to,
      cc,
      receivedOn,
      subject: subject ? subject.replace(/"/g, '').trim() : '(no subject)',
      messageId,
      isDraft: labelIds ? labelIds.includes('DRAFT') : false,
    };
  }
  private async parseOutgoing({
    to,
    subject,
    message,
    attachments,
    headers,
    cc,
    bcc,
    fromEmail,
    originalMessage = null,
  }: IOutgoingMessage) {
    const msg = createMimeMessage();

    const defaultFromEmail = this.config.auth?.email || 'nobody@example.com';
    const senderEmail = fromEmail || defaultFromEmail;

    msg.setSender(`${fromEmail}`);

    const uniqueRecipients = new Set<string>();

    if (!Array.isArray(to)) {
      throw new Error('Recipient address required');
    }

    if (to.length === 0) {
      throw new Error('Recipient address required');
    }

    const toRecipients = to
      .filter((recipient) => {
        if (!recipient || !recipient.email) {
          return false;
        }

        const email = recipient.email.toLowerCase();

        if (!uniqueRecipients.has(email)) {
          uniqueRecipients.add(email);
          return true;
        }
        return false;
      })
      .map((recipient) => {
        const emailMatch = recipient.email.match(/<([^>]+)>/);
        const email = emailMatch ? emailMatch[1] : recipient.email;
        if (!email) {
          throw new Error('Invalid email address');
        }
        return {
          name: recipient.name || '',
          addr: email,
        };
      });

    if (toRecipients.length > 0) {
      msg.setRecipients(toRecipients);
    } else {
      throw new Error('No valid recipients found in To field');
    }

    if (Array.isArray(cc) && cc.length > 0) {
      const ccRecipients = cc
        .filter((recipient) => {
          const email = recipient.email.toLowerCase();
          if (!uniqueRecipients.has(email) && email !== senderEmail) {
            uniqueRecipients.add(email);
            return true;
          }
          return false;
        })
        .map((recipient) => ({
          name: recipient.name || '',
          addr: recipient.email,
        }));

      if (ccRecipients.length > 0) {
        msg.setCc(ccRecipients);
      }
    }

    if (Array.isArray(bcc) && bcc.length > 0) {
      const bccRecipients = bcc
        .filter((recipient) => {
          const email = recipient.email.toLowerCase();
          if (!uniqueRecipients.has(email) && email !== senderEmail) {
            uniqueRecipients.add(email);
            return true;
          }
          return false;
        })
        .map((recipient) => ({
          name: recipient.name || '',
          addr: recipient.email,
        }));

      if (bccRecipients.length > 0) {
        msg.setBcc(bccRecipients);
      }
    }

    msg.setSubject(subject);

    const { html: processedMessage, inlineImages } = await sanitizeTipTapHtml(message.trim());

    if (originalMessage) {
      msg.addMessage({
        contentType: 'text/html',
        data: `${processedMessage}${originalMessage}`,
      });
    } else {
      msg.addMessage({
        contentType: 'text/html',
        data: processedMessage,
      });
    }

    if (inlineImages.length > 0) {
      for (const image of inlineImages) {
        msg.addAttachment({
          inline: true,
          filename: `${image.cid}`,
          contentType: image.mimeType,
          data: image.data,
          headers: {
            'Content-ID': `<${image.cid}>`,
            'Content-Disposition': 'inline',
          },
        });
      }
    }

    if (headers) {
      Object.entries(headers).forEach(([key, value]) => {
        if (value) {
          if (key.toLowerCase() === 'references' && value) {
            const refs = value
              .split(' ')
              .filter(Boolean)
              .map((ref) => {
                if (!ref.startsWith('<')) ref = `<${ref}`;
                if (!ref.endsWith('>')) ref = `${ref}>`;
                return ref;
              });
            msg.setHeader(key, refs.join(' '));
          } else {
            msg.setHeader(key, value);
          }
        }
      });
    }

    if (attachments?.length > 0) {
      for (const file of attachments) {
        let base64Content: string | undefined;

        if (typeof (file as any)?.base64 === 'string') {
          base64Content = (file as any).base64;
        } else if (typeof (file as any)?.arrayBuffer === 'function') {
          const buffer = Buffer.from(await (file as any).arrayBuffer());
          base64Content = buffer.toString('base64');
        }

        if (!base64Content) continue;

        msg.addAttachment({
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          data: base64Content,
        });
      }
    }

    const emailContent = msg.asRaw();
    const encodedMessage = Buffer.from(emailContent).toString('base64');

    return {
      raw: encodedMessage,
    };
  }

  private async parseDraft(draft: gmail_v1.Schema$Draft): Promise<ParsedDraft | null> {
    const message = draft.message;
    if (!message?.id || !message.payload || !draft.id) return null;
    const headers = message.payload.headers ?? [];
    const header = (name: string) =>
      headers
        .filter((entry) => entry.name?.toLowerCase() === name)
        .map((entry) => entry.value ?? '')
        .join(name === 'references' ? ' ' : ', ');
    const recipients = (name: string) => draftAddresses(header(name)).map((entry) => entry.addr);
    const bodyParts = (part: gmail_v1.Schema$MessagePart): gmail_v1.Schema$MessagePart[] => {
      const disposition =
        part.headers?.find((entry) => entry.name?.toLowerCase() === 'content-disposition')?.value ??
        '';
      if (part.filename || /^attachment/i.test(disposition) || part.mimeType === 'message/rfc822')
        return [];
      if (part.mimeType === 'text/html' || part.mimeType === 'text/plain') return [part];
      const children = (part.parts ?? []).map(bodyParts);
      if (part.mimeType === 'multipart/alternative') {
        return (
          children.find((parts) => parts.some((child) => child.mimeType === 'text/html')) ??
          children.find((parts) => parts.length) ??
          []
        );
      }
      return children.flat();
    };
    const loadPart = async (part: gmail_v1.Schema$MessagePart, allowEmptyBody = false) => {
      const encoded =
        typeof part.body?.data === 'string'
          ? fromBase64Url(part.body.data)
          : part.body?.attachmentId
            ? await this.getAttachment(message.id!, part.body.attachmentId, true)
            : allowEmptyBody && part.body?.size === 0
              ? ''
              : undefined;
      if (
        encoded === undefined ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) ||
        encoded.replace(/=+$/, '').length % 4 === 1 ||
        (part.body?.size != null && Buffer.from(encoded, 'base64').length !== part.body.size)
      ) {
        throw new Error('Draft content is incomplete. Try loading the draft again.');
      }
      return encoded;
    };
    const selectedBodyParts = bodyParts(message.payload);
    const body = await Promise.all(
      selectedBodyParts.map(async (part) => {
        const contentType =
          part.headers?.find((entry) => entry.name?.toLowerCase() === 'content-type')?.value ?? '';
        const charset = /charset=["']?([^;"'\s]+)/i.exec(contentType)?.[1] ?? 'utf-8';
        const decoded = new TextDecoder(charset, { fatal: true }).decode(
          Buffer.from(await loadPart(part, true), 'base64'),
        );
        return part.mimeType === 'text/html'
          ? decoded
          : he.encode(decoded).replace(/\r?\n/g, '<br>');
      }),
    );
    const originalContent = body.join('');
    const content = await this.resolveInlineImages(
      message.payload,
      message.id,
      originalContent,
      { bytes: 4 * MAX_INLINE_IMAGE_BYTES, images: 40 },
      (messageId, attachmentId) => this.getAttachment(messageId, attachmentId, true),
      true,
    );
    const referencedCids = new Set<string>();
    const $ = cheerio.load(originalContent);
    $('img[src]').each((_, element) => {
      const source = ($(element).attr('src') ?? '').trim();
      if (/^cid:/i.test(source)) {
        referencedCids.add(decodeURIComponent(source.slice(4)).replace(/^<|>$/g, '').trim());
      }
    });
    const attachmentParts = this.findAttachments([message.payload], true).filter((part) => {
      const cid = part.headers
        ?.find((entry) => entry.name?.toLowerCase() === 'content-id')
        ?.value?.trim()
        .replace(/^<|>$/g, '')
        .trim();
      // Referenced image bytes are now in the editable HTML and will be embedded on save.
      return !cid || !referencedCids.has(cid);
    });
    const attachments: NonNullable<ParsedDraft['attachments']> = [];
    for (const [index, part] of attachmentParts.entries()) {
      const attachmentBody = await loadPart(part);
      attachments.push({
        filename: part.filename || `attachment-${part.partId || index + 1}`,
        mimeType: part.mimeType || 'application/octet-stream',
        size: Buffer.from(attachmentBody, 'base64').length,
        attachmentId: this.attachmentPartId(message.id, part, index),
        headers: (part.headers ?? []).map((entry) => ({
          name: entry.name ?? '',
          value: entry.value ?? '',
        })),
        body: attachmentBody,
      });
    }
    const sender = recipients('from');
    return {
      id: draft.id,
      to: recipients('to'),
      cc: recipients('cc'),
      bcc: recipients('bcc'),
      subject: header('subject').trim(),
      content,
      attachments,
      fromEmail: sender[0],
      threadId: message.threadId ?? null,
      headers: {
        'In-Reply-To': header('in-reply-to').replace(/\r?\n[ \t]+/g, ' ') || undefined,
        References: header('references').replace(/\r?\n[ \t]+/g, ' ') || undefined,
      },
      rawMessage: message,
    };
  }

  private async withErrorHandler<T>(
    operation: string,
    fn: () => Promise<T> | T,
    context?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await Promise.resolve(fn());
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      const isFatal = FatalErrors.includes(error.message);
      console.error(
        `[${isFatal ? 'FATAL_ERROR' : 'ERROR'}] [Gmail Driver] Operation: ${operation}`,
        {
          error: error.message,
          code: error.code,
          context: sanitizeContext(context),
          stack: error.stack,
          isFatal,
        },
      );
      if (isFatal) await deleteActiveConnection();
      throw new StandardizedError(error, operation, context);
    }
  }
  private withSyncErrorHandler<T>(
    operation: string,
    fn: () => T,
    context?: Record<string, unknown>,
  ): T {
    try {
      return fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      const isFatal = FatalErrors.includes(error.message);
      console.error(`[Gmail Driver Error] Operation: ${operation}`, {
        error: error.message,
        code: error.code,
        context: sanitizeContext(context),
        stack: error.stack,
        isFatal,
      });
      if (isFatal) void deleteActiveConnection();
      throw new StandardizedError(error, operation, context);
    }
  }

  private async resolveInlineImages(
    payload: gmail_v1.Schema$MessagePart | null | undefined,
    messageId: string | null | undefined,
    html: string,
    budget: { bytes: number; images: number },
    fetchAttachment: (messageId: string, attachmentId: string) => Promise<string>,
    strict = false,
  ): Promise<string> {
    if (!payload || !/cid:/i.test(html)) return html;
    const $ = cheerio.load(html);
    const cidFromSource = (source: string) => {
      if (!/^cid:/i.test(source.trim())) return null;
      try {
        return decodeURIComponent(source.trim().slice(4)).replace(/^<|>$/g, '').trim();
      } catch {
        return null;
      }
    };
    const references = new Map<string, number>();
    $('img[src]').each((_, element) => {
      const cid = cidFromSource($(element).attr('src') ?? '');
      if (cid) references.set(cid, (references.get(cid) ?? 0) + 1);
    });
    if (!references.size) {
      if (strict) throw new Error('This draft contains inline content that cannot be restored.');
      return html;
    }
    const parts = new Map<string, gmail_v1.Schema$MessagePart>();
    const queue = [{ part: payload, depth: 0 }];
    for (let index = 0; index < queue.length && index < 512; index++) {
      const entry = queue[index];
      if (!entry) continue;
      const { part, depth } = entry;
      const cid = part.headers
        ?.find((header) => header.name?.toLowerCase() === 'content-id')
        ?.value?.trim()
        .replace(/^<|>$/g, '')
        .trim();
      if (cid && references.has(cid) && !parts.has(cid)) parts.set(cid, part);
      if (depth < 20 && part.mimeType !== 'message/rfc822') {
        for (const child of (part.parts ?? []).slice(0, 512 - queue.length)) {
          queue.push({ part: child, depth: depth + 1 });
        }
      }
    }
    let messageBytes = 2 * MAX_INLINE_IMAGE_BYTES;
    let messageImages = 20;
    const images = new Map<string, string>();
    for (const [cid, count] of references) {
      const part = parts.get(cid);
      if (!part || !/^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(part.mimeType ?? '')) continue;
      const size = part.body?.size;
      if (size != null && (!Number.isFinite(size) || size < 0 || size > MAX_INLINE_IMAGE_BYTES))
        continue;
      const reserved = (size || MAX_INLINE_IMAGE_BYTES) * count;
      if (
        count > messageImages ||
        count > budget.images ||
        reserved > messageBytes ||
        reserved > budget.bytes
      )
        continue;
      // Reserve before awaiting: messages share this budget and fetch at most four parts at once.
      messageImages -= count;
      budget.images -= count;
      messageBytes -= reserved;
      budget.bytes -= reserved;
      let image: ReturnType<typeof inlineImageDataUrl> = null;
      try {
        const data =
          part.body?.data ||
          (messageId && part.body?.attachmentId
            ? await fetchAttachment(messageId, part.body.attachmentId)
            : '');
        if (strict && size != null && Buffer.from(fromBase64Url(data), 'base64').length !== size) {
          throw new Error('Draft inline attachment data is incomplete.');
        }
        image = inlineImageDataUrl(part.mimeType ?? '', data);
      } catch {
        // The renderer shows an unavailable placeholder for unresolved CID references.
      }
      messageBytes += reserved;
      budget.bytes += reserved;
      const actualBytes = (image?.bytes ?? 0) * count;
      if (image && actualBytes <= messageBytes && actualBytes <= budget.bytes) {
        messageBytes -= actualBytes;
        budget.bytes -= actualBytes;
        images.set(cid, image.url);
      }
    }
    $('img[src]').each((_, element) => {
      const cid = cidFromSource($(element).attr('src') ?? '');
      const image = cid ? images.get(cid) : undefined;
      if (image) $(element).attr('src', image);
    });
    const resolved = $.html();
    if (strict && /cid:/i.test(resolved)) {
      throw new Error('A draft inline attachment could not be restored. Try loading it again.');
    }
    return resolved;
  }

  private attachmentPartId(messageId: string, part: gmail_v1.Schema$MessagePart, index: number) {
    return (
      part.body?.attachmentId ||
      (part.partId ? `part:${messageId}:id:${part.partId}` : `part:${messageId}:index:${index}`)
    );
  }

  private findAttachments(
    parts: gmail_v1.Schema$MessagePart[],
    includeAll = false,
  ): gmail_v1.Schema$MessagePart[] {
    let results: gmail_v1.Schema$MessagePart[] = [];

    for (const part of parts) {
      const contentDisposition =
        part.headers?.find((header) => header.name?.toLowerCase() === 'content-disposition')
          ?.value ?? '';
      const isInline = contentDisposition.toLowerCase().includes('inline');
      const hasContentId = part.headers?.some(
        (header) => header.name?.toLowerCase() === 'content-id',
      );
      if (includeAll) {
        if (
          part.filename ||
          /^attachment/i.test(contentDisposition) ||
          hasContentId ||
          part.mimeType === 'message/rfc822' ||
          (!part.parts?.length && part.mimeType !== 'text/html' && part.mimeType !== 'text/plain')
        ) {
          results.push(part);
        }
      } else if (part.filename && (!isInline || !hasContentId)) {
        results.push(part);
      }

      if (part.parts && Array.isArray(part.parts) && part.mimeType !== 'message/rfc822') {
        results = results.concat(this.findAttachments(part.parts, includeAll));
      }
    }

    return results;
  }

  private async resolveLabelId(labelName: string): Promise<string> {
    if (this.systemLabelIds.has(labelName)) {
      return labelName;
    }

    if (this.labelIdCache[labelName]) {
      return this.labelIdCache[labelName];
    }

    const userLabels = await this.getUserLabels();
    const existing =
      userLabels.find((label) => label.id === labelName) ??
      (labelName.startsWith('Label_')
        ? undefined
        : userLabels.find((label) => label.name?.toLowerCase() === labelName.toLowerCase()));
    if (existing && existing.id) {
      this.labelIdCache[labelName] = existing.id;
      return existing.id;
    }
    if (labelName.startsWith('Label_')) {
      throw new Error('This Gmail label no longer exists. Refresh labels and try again.');
    }
    const prettifiedName = labelName.charAt(0).toUpperCase() + labelName.slice(1).toLowerCase();
    await this.createLabel({ name: prettifiedName });

    const refreshedLabels = await this.getUserLabels();
    const created = refreshedLabels.find(
      (l) => l.name?.toLowerCase() === prettifiedName.toLowerCase(),
    );
    if (!created || !created.id) {
      throw new Error(`Failed to create or retrieve Gmail label '${labelName}'.`);
    }

    this.labelIdCache[labelName] = created.id;
    return created.id;
  }
}
