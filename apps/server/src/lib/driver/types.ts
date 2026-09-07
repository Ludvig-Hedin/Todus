import type { IOutgoingMessage, ParsedMessage, Label, DeleteAllSpamResponse } from '../../types';
import { ParsedMessageSchema } from '../../types';
import type { CreateDraftData } from '../schemas';
import { z } from 'zod';

export interface IGetThreadResponse {
  messages: ParsedMessage[];
  latest?: ParsedMessage;
  hasUnread: boolean;
  totalReplies: number;
  labels: { id: string; name: string }[];
  isLatestDraft?: boolean;
  threadDetailUpdatedAt?: string | null;
}

export const IGetThreadResponseSchema = z.object({
  messages: z.array(ParsedMessageSchema),
  latest: ParsedMessageSchema.optional(),
  hasUnread: z.boolean(),
  totalReplies: z.number(),
  labels: z.array(z.object({ id: z.string(), name: z.string() })),
  isLatestDraft: z.boolean().optional(),
  threadDetailUpdatedAt: z.string().nullable().optional(),
});

export interface ThreadSummary {
  id: string;
  historyId: string | null;
  latestSender?: {
    name?: string;
    email: string;
  } | null;
  latestSubject?: string | null;
  latestReceivedOn?: string | null;
  hasUnread?: boolean;
  isStarred?: boolean;
  isImportant?: boolean;
  labelIds?: string[];
  snippet?: string | null;
  hasDraft?: boolean;
  summaryUpdatedAt?: string | null;
  $raw?: unknown;
}

const threadSummarySchema = z.object({
  id: z.string(),
  historyId: z.string().nullable(),
  latestSender: z
    .object({
      name: z.string().optional(),
      email: z.string(),
    })
    .nullable()
    .optional(),
  latestSubject: z.string().nullable().optional(),
  latestReceivedOn: z.string().nullable().optional(),
  hasUnread: z.boolean().optional(),
  isStarred: z.boolean().optional(),
  isImportant: z.boolean().optional(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().nullable().optional(),
  hasDraft: z.boolean().optional(),
  summaryUpdatedAt: z.string().nullable().optional(),
  $raw: z.unknown().optional(),
});

export interface ParsedDraft {
  id: string;
  to?: string[];
  subject?: string;
  content?: string;
  fromEmail?: string;
  threadId?: string | null;
  headers?: { 'In-Reply-To'?: string; References?: string };
  attachments?: {
    filename: string;
    mimeType: string;
    body: string;
    size: number;
    attachmentId: string;
    headers: { name: string; value: string }[];
  }[];
  rawMessage?: {
    id?: string | null;
    internalDate?: string | null;
    threadId?: string | null;
    payload?: { headers?: { name?: string | null; value?: string | null }[] } | null;
  };
  cc?: string[];
  bcc?: string[];
}

export interface IConfig {
  auth?: {
    access_token: string;
    refresh_token: string;
    email: string;
  };
}

export type ManagerConfig = {
  auth: {
    userId: string;
    // accountId: string;
    accessToken: string;
    refreshToken: string;
    email: string;
  };
};

export interface MailManager {
  config: ManagerConfig;
  getMessageAttachments(id: string): Promise<
    {
      filename: string;
      mimeType: string;
      size: number;
      attachmentId: string;
      headers: { name: string; value: string }[];
      body: string;
    }[]
  >;
  get(id: string): Promise<IGetThreadResponse>;
  create(data: IOutgoingMessage): Promise<{ id?: string | null }>;
  sendDraft(id: string, data: IOutgoingMessage): Promise<void>;
  createDraft(
    data: CreateDraftData,
  ): Promise<{ id?: string | null; success?: boolean; error?: string }>;
  getDraft(id: string): Promise<ParsedDraft>;
  listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }): Promise<{
    threads: { id: string; historyId: string | null; $raw: unknown }[];
    nextPageToken: string | null;
  }>;
  delete(id: string): Promise<void>;
  deleteThread?(id: string): Promise<void>;
  deleteDraft(id: string): Promise<void>;
  list(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string | number;
  }): Promise<{
    threads: { id: string; historyId: string | null; $raw?: unknown }[];
    nextPageToken: string | null;
  }>;
  count(): Promise<{ count?: number; label?: string }[]>;
  getTokens(
    code: string,
  ): Promise<{ tokens: { access_token?: string; refresh_token?: string; expiry_date?: number } }>;
  getUserInfo(
    tokens?: ManagerConfig['auth'],
  ): Promise<{ address: string; name: string; photo: string }>;
  getScope(): string;
  listHistory<T>(historyId: string): Promise<{ history: T[]; historyId: string }>;
  markAsRead(threadIds: string[]): Promise<void>;
  markAsUnread(threadIds: string[]): Promise<void>;
  normalizeIds(id: string[]): { threadIds: string[] };
  modifyLabels(
    id: string[],
    options: { addLabels: string[]; removeLabels: string[] },
  ): Promise<void>;
  getAttachment(messageId: string, attachmentId: string): Promise<string | undefined>;
  getUserLabels(): Promise<Label[]>;
  getLabel(id: string): Promise<Label>;
  createLabel(label: {
    name: string;
    color?: { backgroundColor: string; textColor: string };
  }): Promise<void>;
  updateLabel(
    id: string,
    label: { name: string; color?: { backgroundColor: string; textColor: string } },
  ): Promise<void>;
  deleteLabel(id: string): Promise<void>;
  getEmailAliases(): Promise<{ email: string; name?: string; primary?: boolean }[]>;
  revokeToken(token: string): Promise<boolean>;
  deleteAllSpam(): Promise<DeleteAllSpamResponse>;
  getRawEmail(id: string): Promise<string>;
}

export interface IGetThreadsResponse {
  threads: ThreadSummary[];
  nextPageToken: string | null;
}

export const IGetThreadsResponseSchema = z.object({
  threads: z.array(threadSummarySchema),
  nextPageToken: z.string().nullable(),
});
