import {
  task,
  taskDeletion,
  taskFolder,
  folderItem,
  aiConversation,
  connection,
} from '../../db/schema';
import { eq, and, desc, asc, like, sql, inArray, isNotNull, lte } from 'drizzle-orm';
import { getActiveConnection, getZeroDB } from '../../lib/server-utils';
import { resolveTaskModel, taskGenerationOptions } from '../../lib/ai-model-policy';
import { collectDeletionWinsIDs } from './task-sync-policy';
import { parseThreadIdentity } from '@zero/shared';
import { privateProcedure, router } from '../trpc';
import { TRPCError } from '@trpc/server';
import { createDb } from '../../db';
import { generateObject } from 'ai';
import { env } from '../../env';
import { z } from 'zod';

// Helper to get a direct Drizzle DB connection
const getDb = () => createDb(env.HYPERDRIVE.connectionString);

// ─── Task Router ───────────────────────────────────────────────────────

export const tasksRouter = router({
  list: privateProcedure
    .input(
      z
        .object({
          folderId: z.string().optional(),
          status: z.enum(['todo', 'doing', 'done']).optional(),
          search: z.string().optional(),
          sortBy: z.enum(['newest', 'oldest', 'priority']).optional().default('newest'),
          limit: z.number().optional().default(100),
          offset: z.number().optional().default(0),
        })
        .optional()
        .default({}),
    )
    .query(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const conditions = [eq(task.userId, ctx.sessionUser.id)];

        if (input.folderId) {
          conditions.push(eq(task.folderId, input.folderId));
        }
        if (input.status) {
          conditions.push(eq(task.status, input.status));
        }
        if (input.search) {
          // Escape SQL LIKE wildcards in user input so a query of "50%" doesn't match
          // every title containing "50". `\` is the default LIKE escape in Postgres.
          const escapedSearch = input.search.replace(/[\\%_]/g, '\\$&');
          conditions.push(like(task.title, `%${escapedSearch}%`));
        }

        // Priority is a varchar enum; ranked numerically via CASE so 'high' < 'medium' < 'low' < 'none'.
        // Tie-break on createdAt desc so equal priorities are still newest-first.
        const priorityRank = sql`CASE ${task.priority}
          WHEN 'high' THEN 0
          WHEN 'medium' THEN 1
          WHEN 'low' THEN 2
          ELSE 3
        END`;
        const orderBy =
          input.sortBy === 'oldest'
            ? [asc(task.createdAt)]
            : input.sortBy === 'priority'
              ? [asc(priorityRank), desc(task.createdAt)]
              : [desc(task.createdAt)];

        const tasks = await db
          .select()
          .from(task)
          .where(and(...conditions))
          .orderBy(...orderBy)
          .limit(input.limit)
          .offset(input.offset);

        return { tasks };
      } finally {
        await conn.end();
      }
    }),

  deleted: privateProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(500).optional().default(200),
          offset: z.number().int().min(0).optional().default(0),
        })
        .optional()
        .default({}),
    )
    .query(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const deletions = await db
          .select({ taskId: taskDeletion.taskId, deletedAt: taskDeletion.deletedAt })
          .from(taskDeletion)
          .where(eq(taskDeletion.userId, ctx.sessionUser.id))
          .orderBy(desc(taskDeletion.deletedAt), asc(taskDeletion.taskId))
          .limit(input.limit)
          .offset(input.offset);

        return { deletions };
      } finally {
        await conn.end();
      }
    }),

  create: privateProcedure
    .input(
      z.object({
        id: z.string().optional(),
        title: z.string(),
        description: z.string().optional().default(''),
        status: z.enum(['todo', 'doing', 'done']).optional().default('todo'),
        priority: z.enum(['none', 'low', 'medium', 'high']).optional().default('none'),
        dueDate: z.string().datetime().optional().nullable(),
        folderId: z.string().optional().nullable(),
        reminderIdentifier: z.string().optional().nullable(),
        emailThreadId: z.string().optional().nullable(),
        eventId: z.string().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const id = input.id ?? crypto.randomUUID();
        const now = new Date();

        const created = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(task)
            .values({
              id,
              userId: ctx.sessionUser.id,
              title: input.title,
              description: input.description,
              status: input.status,
              priority: input.priority,
              dueDate: input.dueDate ? new Date(input.dueDate) : null,
              folderId: input.folderId ?? null,
              reminderIdentifier: input.reminderIdentifier ?? null,
              emailThreadId: input.emailThreadId ?? null,
              eventId: input.eventId ?? null,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          await tx
            .delete(taskDeletion)
            .where(and(eq(taskDeletion.taskId, id), eq(taskDeletion.userId, ctx.sessionUser.id)));
          return row;
        });

        return { task: created };
      } finally {
        await conn.end();
      }
    }),

  update: privateProcedure
    .input(
      z.object({
        id: z.string(),
        data: z.object({
          title: z.string().optional(),
          description: z.string().optional(),
          status: z.enum(['todo', 'doing', 'done']).optional(),
          priority: z.enum(['none', 'low', 'medium', 'high']).optional(),
          dueDate: z.string().datetime().optional().nullable(),
          folderId: z.string().optional().nullable(),
          reminderIdentifier: z.string().optional().nullable(),
          emailThreadId: z.string().optional().nullable(),
          eventId: z.string().optional().nullable(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const updateData: Record<string, unknown> = { updatedAt: new Date() };

        if (input.data.title !== undefined) updateData.title = input.data.title;
        if (input.data.description !== undefined) updateData.description = input.data.description;
        if (input.data.status !== undefined) updateData.status = input.data.status;
        if (input.data.priority !== undefined) updateData.priority = input.data.priority;
        if (input.data.dueDate !== undefined)
          updateData.dueDate = input.data.dueDate ? new Date(input.data.dueDate) : null;
        if (input.data.folderId !== undefined) updateData.folderId = input.data.folderId;
        if (input.data.reminderIdentifier !== undefined)
          updateData.reminderIdentifier = input.data.reminderIdentifier;
        if (input.data.emailThreadId !== undefined)
          updateData.emailThreadId = input.data.emailThreadId;
        if (input.data.eventId !== undefined) updateData.eventId = input.data.eventId;

        const [updated] = await db
          .update(task)
          .set(updateData)
          .where(and(eq(task.id, input.id), eq(task.userId, ctx.sessionUser.id)))
          .returning();

        if (!updated) {
          throw new Error('Task not found');
        }

        return { task: updated };
      } finally {
        await conn.end();
      }
    }),

  delete: privateProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const { db, conn } = getDb();
    try {
      const deletedAt = new Date();
      await db.transaction(async (tx) => {
        await tx
          .delete(task)
          .where(and(eq(task.id, input.id), eq(task.userId, ctx.sessionUser.id)));
        await tx
          .insert(taskDeletion)
          .values({ taskId: input.id, userId: ctx.sessionUser.id, deletedAt })
          .onConflictDoUpdate({
            target: [taskDeletion.userId, taskDeletion.taskId],
            set: { deletedAt },
          });
      });

      return { success: true };
    } finally {
      await conn.end();
    }
  }),

  // Batch sync endpoint — iOS sends offline mutations (upsert/delete)
  sync: privateProcedure
    .input(
      z.object({
        mutations: z.array(
          z.object({
            type: z.enum(['upsert', 'delete']),
            id: z.string(),
            payload: z
              .object({
                title: z.string().optional(),
                description: z.string().optional(),
                status: z.enum(['todo', 'doing', 'done']).optional(),
                priority: z.enum(['none', 'low', 'medium', 'high']).optional(),
                dueDate: z.string().datetime().optional().nullable(),
                folderId: z.string().optional().nullable(),
                reminderIdentifier: z.string().optional().nullable(),
                emailThreadId: z.string().optional().nullable(),
                eventId: z.string().optional().nullable(),
              })
              .optional(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const syncedIds: string[] = [];
        const now = new Date();
        await db.transaction(async (tx) => {
          const upsertIDs = input.mutations
            .filter((mutation) => mutation.type === 'upsert')
            .map((mutation) => mutation.id);
          const persistedDeletions =
            upsertIDs.length > 0
              ? await tx
                  .select({ taskId: taskDeletion.taskId })
                  .from(taskDeletion)
                  .where(
                    and(
                      eq(taskDeletion.userId, ctx.sessionUser.id),
                      inArray(taskDeletion.taskId, upsertIDs),
                    ),
                  )
              : [];
          const deletedIDs = collectDeletionWinsIDs(
            input.mutations,
            persistedDeletions.map((row) => row.taskId),
          );

          for (const mutation of input.mutations) {
            if (mutation.type === 'delete') {
              await tx
                .delete(task)
                .where(and(eq(task.id, mutation.id), eq(task.userId, ctx.sessionUser.id)));
              await tx
                .insert(taskDeletion)
                .values({ taskId: mutation.id, userId: ctx.sessionUser.id, deletedAt: now })
                .onConflictDoUpdate({
                  target: [taskDeletion.userId, taskDeletion.taskId],
                  set: { deletedAt: now },
                });
              deletedIDs.add(mutation.id);
              syncedIds.push(mutation.id);
            } else if (mutation.type === 'upsert' && mutation.payload) {
              // A stale offline client must not resurrect a task explicitly
              // deleted on another device. UUIDs are never reused by native
              // task creation; the direct `tasks.create` route is the explicit
              // recreate path and clears its matching tombstone transactionally.
              if (deletedIDs.has(mutation.id)) {
                syncedIds.push(mutation.id);
                continue;
              }
              await tx
                .insert(task)
                .values({
                  id: mutation.id,
                  userId: ctx.sessionUser.id,
                  title: mutation.payload.title ?? 'Untitled',
                  description: mutation.payload.description ?? '',
                  status: mutation.payload.status ?? 'todo',
                  priority: mutation.payload.priority ?? 'none',
                  dueDate: mutation.payload.dueDate ? new Date(mutation.payload.dueDate) : null,
                  folderId: mutation.payload.folderId ?? null,
                  reminderIdentifier: mutation.payload.reminderIdentifier ?? null,
                  emailThreadId: mutation.payload.emailThreadId ?? null,
                  eventId: mutation.payload.eventId ?? null,
                  createdAt: now,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: task.id,
                  set: {
                    title: sql`EXCLUDED.title`,
                    description: sql`EXCLUDED.description`,
                    status: sql`EXCLUDED.status`,
                    priority: sql`EXCLUDED.priority`,
                    dueDate: sql`EXCLUDED.due_date`,
                    folderId: sql`EXCLUDED.folder_id`,
                    reminderIdentifier: sql`EXCLUDED.reminder_identifier`,
                    emailThreadId: sql`EXCLUDED.email_thread_id`,
                    eventId: sql`EXCLUDED.event_id`,
                    updatedAt: now,
                  },
                  setWhere: eq(task.userId, ctx.sessionUser.id),
                });
              syncedIds.push(mutation.id);
            }
          }
        });

        return { syncedIds };
      } finally {
        await conn.end();
      }
    }),

  // AI-assisted inbox organization — assigns unfiled tasks to existing folders
  // (or proposes up to two new ones). Pure suggestion endpoint: nothing is
  // written here; the client applies accepted assignments through its normal
  // move/create mutations.
  organize: privateProcedure
    .input(
      z.object({
        tasks: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().max(500),
              description: z.string().max(2000).optional().default(''),
            }),
          )
          .min(1)
          .max(100),
        folders: z.array(z.object({ id: z.string(), name: z.string().max(200) })).max(50),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const zeroDB = await getZeroDB(ctx.sessionUser.id);
      const settingsRow = await zeroDB.findUserSettings();

      const folderList = input.folders.map((f) => `- id=${f.id} name="${f.name}"`).join('\n');
      const taskList = input.tasks
        .map(
          (t) =>
            `- id=${t.id} title="${t.title}"${t.description ? ` description="${t.description}"` : ''}`,
        )
        .join('\n');

      const result = await generateObject({
        model: resolveTaskModel('extraction', ctx.sessionUser.id, settingsRow?.settings),
        ...taskGenerationOptions('extraction'),
        system: [
          'You organize a personal to-do inbox into folders.',
          'For each task, pick the best-fitting existing folder id, or — only when no existing folder fits and several tasks share an obvious theme — propose a short new folder name (1-2 words, in the language the tasks are written in).',
          'Propose at most 2 distinct new folder names across the whole batch.',
          'If a task fits nothing confidently, return folderId=null and newFolderName=null so it stays in the inbox.',
          'Never invent folder ids. Return exactly one assignment per task id.',
        ].join(' '),
        prompt: `Existing folders:\n${folderList || '(none)'}\n\nUnfiled tasks:\n${taskList}`,
        schema: z.object({
          assignments: z.array(
            z.object({
              taskId: z.string(),
              folderId: z.string().nullable(),
              newFolderName: z.string().nullable(),
            }),
          ),
        }),
        output: 'object',
      });

      // Sanitize: unknown folder ids are dropped, new-folder proposals clamped
      // to the 2 most common names, one assignment per known task id.
      const knownFolderIds = new Set(input.folders.map((f) => f.id));
      const knownTaskIds = new Set(input.tasks.map((t) => t.id));
      const newNameCounts = new Map<string, number>();
      for (const a of result.object.assignments) {
        const name = a.newFolderName?.trim();
        if (name && !a.folderId) {
          newNameCounts.set(name, (newNameCounts.get(name) ?? 0) + 1);
        }
      }
      const allowedNewNames = new Set(
        [...newNameCounts.entries()]
          .sort((x, y) => y[1] - x[1])
          .slice(0, 2)
          .map(([name]) => name),
      );

      const seen = new Set<string>();
      const assignments = result.object.assignments
        .filter((a) => knownTaskIds.has(a.taskId) && !seen.has(a.taskId) && seen.add(a.taskId))
        .map((a) => {
          const folderId = a.folderId && knownFolderIds.has(a.folderId) ? a.folderId : null;
          const trimmed = a.newFolderName?.trim() ?? null;
          const newFolderName =
            !folderId && trimmed && allowedNewNames.has(trimmed) ? trimmed : null;
          return { taskId: a.taskId, folderId, newFolderName };
        });

      return { assignments };
    }),
});

// ─── Folder Router ─────────────────────────────────────────────────────

const itemTypeEnum = z.enum(['email', 'event', 'doc']);

// Cross-type item shape returned by listContents and summary.recentItems.
type ContentItemType = 'task' | 'chat' | 'email' | 'event' | 'doc';
type ContentItem = {
  type: ContentItemType;
  id: string;
  title: string;
  subtitle?: string | null;
  connectionId?: string;
  sortAt: string; // ISO timestamp used to merge across sources
};

// Used by summary's per-folder breakdown.
type TypeBreakdown = {
  tasks: number;
  chats: number;
  emails: number;
  events: number;
  docs: number;
};

const emptyBreakdown = (): TypeBreakdown => ({ tasks: 0, chats: 0, emails: 0, events: 0, docs: 0 });

export const foldersRouter = router({
  list: privateProcedure.query(async ({ ctx }) => {
    const { db, conn } = getDb();
    try {
      const folders = await db
        .select()
        .from(taskFolder)
        .where(eq(taskFolder.userId, ctx.sessionUser.id))
        .orderBy(asc(taskFolder.position), asc(taskFolder.createdAt));

      return { folders };
    } finally {
      await conn.end();
    }
  }),

  create: privateProcedure
    .input(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        color: z.string().optional().nullable(),
        icon: z.string().optional().nullable(),
        position: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const id = input.id ?? crypto.randomUUID();
        const now = new Date();

        const [created] = await db
          .insert(taskFolder)
          .values({
            id,
            userId: ctx.sessionUser.id,
            name: input.name,
            color: input.color ?? null,
            icon: input.icon ?? null,
            position: input.position ?? 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        return { folder: created };
      } finally {
        await conn.end();
      }
    }),

  update: privateProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        color: z.string().optional().nullable(),
        icon: z.string().optional().nullable(),
        position: z.number().int().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const updateData: Record<string, unknown> = { updatedAt: new Date() };
        if (input.name !== undefined) updateData.name = input.name;
        if (input.color !== undefined) updateData.color = input.color;
        if (input.icon !== undefined) updateData.icon = input.icon;
        if (input.position !== undefined) updateData.position = input.position;

        const [updated] = await db
          .update(taskFolder)
          .set(updateData)
          .where(and(eq(taskFolder.id, input.id), eq(taskFolder.userId, ctx.sessionUser.id)))
          .returning();

        if (!updated) {
          throw new Error('Folder not found');
        }

        return { folder: updated };
      } finally {
        await conn.end();
      }
    }),

  delete: privateProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const { db, conn } = getDb();
    try {
      // Tasks in this folder will have folderId set to null (onDelete: 'set null'),
      // AI conversations the same. folder_item rows cascade delete.
      await db
        .delete(taskFolder)
        .where(and(eq(taskFolder.id, input.id), eq(taskFolder.userId, ctx.sessionUser.id)));

      return { success: true };
    } finally {
      await conn.end();
    }
  }),

  // Custom ordering — sets position from index for the provided IDs.
  reorder: privateProcedure
    .input(z.object({ orderedIds: z.array(z.string()) }))
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const now = new Date();
        await Promise.all(
          input.orderedIds.map((id, idx) =>
            db
              .update(taskFolder)
              .set({ position: idx, updatedAt: now })
              .where(and(eq(taskFolder.id, id), eq(taskFolder.userId, ctx.sessionUser.id))),
          ),
        );
        return { success: true };
      } finally {
        await conn.end();
      }
    }),

  // Batch sync endpoint — iOS sends offline folder mutations (upsert/delete)
  sync: privateProcedure
    .input(
      z.object({
        mutations: z.array(
          z.discriminatedUnion('type', [
            z.object({
              type: z.literal('upsert'),
              id: z.string(),
              name: z.string(),
              color: z.string().nullable().optional(),
              icon: z.string().nullable().optional(),
              position: z.number().optional(),
            }),
            z.object({
              type: z.literal('delete'),
              id: z.string(),
            }),
          ]),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        const syncedIds: string[] = [];
        const now = new Date();

        for (const mutation of input.mutations) {
          if (mutation.type === 'upsert') {
            await db
              .insert(taskFolder)
              .values({
                id: mutation.id,
                userId: ctx.sessionUser.id,
                name: mutation.name,
                color: mutation.color ?? null,
                icon: mutation.icon ?? null,
                position: mutation.position ?? 0,
                createdAt: now,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: taskFolder.id,
                set: {
                  name: sql`EXCLUDED.name`,
                  color: sql`EXCLUDED.color`,
                  icon: sql`EXCLUDED.icon`,
                  position: sql`COALESCE(EXCLUDED.position, task_folder.position)`,
                  updatedAt: now,
                },
                setWhere: eq(taskFolder.userId, ctx.sessionUser.id),
              });
            syncedIds.push(mutation.id);
          } else {
            await db
              .delete(taskFolder)
              .where(
                and(eq(taskFolder.id, mutation.id), eq(taskFolder.userId, ctx.sessionUser.id)),
              );
            syncedIds.push(mutation.id);
          }
        }

        return { syncedIds };
      } finally {
        await conn.end();
      }
    }),

  // Add an email/event/doc bookmark to a folder. Tasks and chats use their own
  // folderId column instead — clients call tasks.update / ai.saveConversation.
  addItem: privateProcedure
    .input(
      z.object({
        folderId: z.string(),
        itemType: itemTypeEnum,
        itemId: z.string(),
        metadata: z.record(z.unknown()).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        // Verify folder belongs to user.
        const [folder] = await db
          .select({ id: taskFolder.id })
          .from(taskFolder)
          .where(and(eq(taskFolder.id, input.folderId), eq(taskFolder.userId, ctx.sessionUser.id)))
          .limit(1);
        if (!folder) throw new Error('Folder not found');

        if (input.itemType === 'email') {
          let identity: ReturnType<typeof parseThreadIdentity>;
          try {
            identity = parseThreadIdentity(input.itemId);
            if (!identity.threadId) throw new Error('Missing email ID.');
          } catch {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid saved email ID.' });
          }
          const explicitAccount = input.metadata?.connectionId;
          if (
            explicitAccount !== undefined &&
            (typeof explicitAccount !== 'string' || !explicitAccount.trim())
          ) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid email account.' });
          }
          if (
            identity.connectionId &&
            explicitAccount &&
            identity.connectionId !== explicitAccount
          ) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Email account does not match its ID.',
            });
          }
          const accountId =
            (explicitAccount as string | undefined) ??
            identity.connectionId ??
            (await getActiveConnection())?.id;
          if (!accountId)
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose an email account first.' });
          const [ownedAccount] = await db
            .select({ id: connection.id })
            .from(connection)
            .where(and(eq(connection.id, accountId), eq(connection.userId, ctx.sessionUser.id)))
            .limit(1);
          if (!ownedAccount)
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'This email account is unavailable.',
            });

          const metadata = { ...input.metadata, connectionId: accountId };
          const [created] = await db
            .insert(folderItem)
            .values({
              id: crypto.randomUUID(),
              folderId: input.folderId,
              userId: ctx.sessionUser.id,
              itemType: 'email',
              itemId: identity.threadId,
              metadata,
              position: 0,
              createdAt: new Date(),
            })
            .onConflictDoNothing({
              target: [folderItem.folderId, folderItem.itemType, folderItem.itemId],
            })
            .returning();
          if (created) return { item: created };

          // The existing key cannot hold the same provider ID from two accounts.
          // Keep legacy unknown accounts intact and reject conflicting saves atomically.
          const [updated] = await db
            .update(folderItem)
            .set({ metadata })
            .where(
              and(
                eq(folderItem.folderId, input.folderId),
                eq(folderItem.userId, ctx.sessionUser.id),
                eq(folderItem.itemType, 'email'),
                eq(folderItem.itemId, identity.threadId),
                sql`${folderItem.metadata}->>'connectionId' = ${accountId}`,
              ),
            )
            .returning();
          if (!updated)
            throw new TRPCError({
              code: 'CONFLICT',
              message:
                'An email with this ID is already saved with another or unknown account. Use another folder, or remove the old saved email first.',
            });
          return { item: updated };
        }

        const id = crypto.randomUUID();
        const [created] = await db
          .insert(folderItem)
          .values({
            id,
            folderId: input.folderId,
            userId: ctx.sessionUser.id,
            itemType: input.itemType,
            itemId: input.itemId,
            metadata: input.metadata ?? null,
            position: 0,
            createdAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [folderItem.folderId, folderItem.itemType, folderItem.itemId],
            set: {
              metadata: sql`EXCLUDED.metadata`,
            },
          })
          .returning();

        return { item: created };
      } finally {
        await conn.end();
      }
    }),

  removeItem: privateProcedure
    .input(
      z.object({
        folderId: z.string(),
        itemType: itemTypeEnum,
        itemId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        await db
          .delete(folderItem)
          .where(
            and(
              eq(folderItem.folderId, input.folderId),
              eq(folderItem.itemType, input.itemType),
              eq(folderItem.itemId, input.itemId),
              eq(folderItem.userId, ctx.sessionUser.id),
            ),
          );
        return { success: true };
      } finally {
        await conn.end();
      }
    }),

  // Returns a unified, sorted feed of all items in a folder: tasks, chats, and
  // bookmarked emails/events/docs. Hydrates display data from cached metadata
  // for emails/events/docs (Gmail/Calendar live in external systems).
  listContents: privateProcedure
    .input(
      z.object({
        folderId: z.string(),
        types: z.array(z.enum(['task', 'chat', 'email', 'event', 'doc'])).optional(),
        limit: z.number().int().min(1).max(200).optional().default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { db, conn } = getDb();
      try {
        // Confirm folder ownership before any reads.
        const [folder] = await db
          .select()
          .from(taskFolder)
          .where(and(eq(taskFolder.id, input.folderId), eq(taskFolder.userId, ctx.sessionUser.id)))
          .limit(1);
        if (!folder) throw new Error('Folder not found');

        const wantsType = (t: ContentItemType) => !input.types || input.types.includes(t);

        const items: ContentItem[] = [];

        if (wantsType('task')) {
          const rows = await db
            .select({
              id: task.id,
              title: task.title,
              status: task.status,
              updatedAt: task.updatedAt,
            })
            .from(task)
            .where(and(eq(task.folderId, input.folderId), eq(task.userId, ctx.sessionUser.id)))
            .orderBy(desc(task.updatedAt))
            .limit(input.limit);
          for (const r of rows) {
            items.push({
              type: 'task',
              id: r.id,
              title: r.title,
              subtitle: r.status,
              sortAt: r.updatedAt.toISOString(),
            });
          }
        }

        if (wantsType('chat')) {
          const rows = await db
            .select({
              id: aiConversation.id,
              title: aiConversation.title,
              updatedAt: aiConversation.updatedAt,
            })
            .from(aiConversation)
            .where(
              and(
                eq(aiConversation.folderId, input.folderId),
                eq(aiConversation.userId, ctx.sessionUser.id),
              ),
            )
            .orderBy(desc(aiConversation.updatedAt))
            .limit(input.limit);
          for (const r of rows) {
            items.push({
              type: 'chat',
              id: r.id,
              title: r.title || 'Untitled chat',
              sortAt: r.updatedAt.toISOString(),
            });
          }
        }

        const polyTypes = (['email', 'event', 'doc'] as const).filter((t) => wantsType(t));
        if (polyTypes.length > 0) {
          const rows = await db
            .select()
            .from(folderItem)
            .where(
              and(
                eq(folderItem.folderId, input.folderId),
                eq(folderItem.userId, ctx.sessionUser.id),
                inArray(folderItem.itemType, polyTypes),
              ),
            )
            .orderBy(desc(folderItem.createdAt))
            .limit(input.limit);
          for (const r of rows) {
            const meta = (r.metadata ?? {}) as Record<string, unknown>;
            items.push({
              type: r.itemType as ContentItemType,
              id: r.itemId,
              connectionId:
                r.itemType === 'email' && typeof meta.connectionId === 'string'
                  ? meta.connectionId
                  : undefined,
              title:
                (meta.title as string | undefined) ??
                (meta.subject as string | undefined) ??
                r.itemId,
              subtitle:
                (meta.subtitle as string | undefined) ??
                (meta.sender as string | undefined) ??
                null,
              sortAt: r.createdAt.toISOString(),
            });
          }
        }

        items.sort((a, b) => (a.sortAt < b.sortAt ? 1 : -1));
        return { items: items.slice(0, input.limit), folder };
      } finally {
        await conn.end();
      }
    }),

  // Powers the folder cards on Home + Tasks views.
  // Returns every folder with item counts, per-type breakdown, and 3 most recent items.
  summary: privateProcedure.query(async ({ ctx }) => {
    const { db, conn } = getDb();
    try {
      const folders = await db
        .select()
        .from(taskFolder)
        .where(eq(taskFolder.userId, ctx.sessionUser.id))
        .orderBy(asc(taskFolder.position), asc(taskFolder.createdAt));

      if (folders.length === 0) return { folders: [] };

      const folderIds = folders.map((f) => f.id);

      const taskRanked = db
        .select({
          folderId: task.folderId,
          id: task.id,
          title: task.title,
          updatedAt: task.updatedAt,
          rn: sql<number>`row_number() over (partition by ${task.folderId} order by ${task.updatedAt} desc)`.as(
            'rn',
          ),
        })
        .from(task)
        .where(
          and(
            eq(task.userId, ctx.sessionUser.id),
            inArray(task.folderId, folderIds),
            isNotNull(task.folderId),
          ),
        )
        .as('task_ranked');

      const chatRanked = db
        .select({
          folderId: aiConversation.folderId,
          id: aiConversation.id,
          title: aiConversation.title,
          updatedAt: aiConversation.updatedAt,
          rn: sql<number>`row_number() over (partition by ${aiConversation.folderId} order by ${aiConversation.updatedAt} desc)`.as(
            'rn',
          ),
        })
        .from(aiConversation)
        .where(
          and(
            eq(aiConversation.userId, ctx.sessionUser.id),
            inArray(aiConversation.folderId, folderIds),
            isNotNull(aiConversation.folderId),
          ),
        )
        .as('chat_ranked');

      const polyRanked = db
        .select({
          folderId: folderItem.folderId,
          itemType: folderItem.itemType,
          itemId: folderItem.itemId,
          metadata: folderItem.metadata,
          createdAt: folderItem.createdAt,
          rn: sql<number>`row_number() over (partition by ${folderItem.folderId} order by ${folderItem.createdAt} desc)`.as(
            'rn',
          ),
        })
        .from(folderItem)
        .where(
          and(eq(folderItem.userId, ctx.sessionUser.id), inArray(folderItem.folderId, folderIds)),
        )
        .as('poly_ranked');

      const [
        taskCountRows,
        chatCountRows,
        polyCountRows,
        taskRecentRows,
        chatRecentRows,
        polyRecentRows,
      ] = await Promise.all([
        db
          .select({
            folderId: task.folderId,
            count: sql<number>`count(*)::int`,
          })
          .from(task)
          .where(
            and(
              eq(task.userId, ctx.sessionUser.id),
              inArray(task.folderId, folderIds),
              isNotNull(task.folderId),
            ),
          )
          .groupBy(task.folderId),
        db
          .select({
            folderId: aiConversation.folderId,
            count: sql<number>`count(*)::int`,
          })
          .from(aiConversation)
          .where(
            and(
              eq(aiConversation.userId, ctx.sessionUser.id),
              inArray(aiConversation.folderId, folderIds),
              isNotNull(aiConversation.folderId),
            ),
          )
          .groupBy(aiConversation.folderId),
        db
          .select({
            folderId: folderItem.folderId,
            itemType: folderItem.itemType,
            count: sql<number>`count(*)::int`,
          })
          .from(folderItem)
          .where(
            and(eq(folderItem.userId, ctx.sessionUser.id), inArray(folderItem.folderId, folderIds)),
          )
          .groupBy(folderItem.folderId, folderItem.itemType),
        db
          .select({
            folderId: taskRanked.folderId,
            id: taskRanked.id,
            title: taskRanked.title,
            updatedAt: taskRanked.updatedAt,
          })
          .from(taskRanked)
          .where(lte(taskRanked.rn, 3)),
        db
          .select({
            folderId: chatRanked.folderId,
            id: chatRanked.id,
            title: chatRanked.title,
            updatedAt: chatRanked.updatedAt,
          })
          .from(chatRanked)
          .where(lte(chatRanked.rn, 3)),
        db
          .select({
            folderId: polyRanked.folderId,
            itemType: polyRanked.itemType,
            itemId: polyRanked.itemId,
            metadata: polyRanked.metadata,
            createdAt: polyRanked.createdAt,
          })
          .from(polyRanked)
          .where(lte(polyRanked.rn, 3)),
      ]);

      const byFolder = new Map<string, { breakdown: TypeBreakdown; items: ContentItem[] }>();
      for (const id of folderIds) byFolder.set(id, { breakdown: emptyBreakdown(), items: [] });

      for (const r of taskCountRows) {
        const fid = r.folderId;
        if (!fid) continue;
        const bucket = byFolder.get(fid);
        if (bucket) bucket.breakdown.tasks = r.count;
      }
      for (const r of chatCountRows) {
        const fid = r.folderId;
        if (!fid) continue;
        const bucket = byFolder.get(fid);
        if (bucket) bucket.breakdown.chats = r.count;
      }
      for (const r of polyCountRows) {
        const bucket = byFolder.get(r.folderId);
        if (!bucket) continue;
        const t = r.itemType as 'email' | 'event' | 'doc';
        if (t === 'email') bucket.breakdown.emails += r.count;
        else if (t === 'event') bucket.breakdown.events += r.count;
        else if (t === 'doc') bucket.breakdown.docs += r.count;
      }

      for (const r of taskRecentRows) {
        const fid = r.folderId;
        if (!fid) continue;
        const bucket = byFolder.get(fid);
        if (!bucket) continue;
        bucket.items.push({
          type: 'task',
          id: r.id,
          title: r.title,
          sortAt: r.updatedAt.toISOString(),
        });
      }
      for (const r of chatRecentRows) {
        const fid = r.folderId;
        if (!fid) continue;
        const bucket = byFolder.get(fid);
        if (!bucket) continue;
        bucket.items.push({
          type: 'chat',
          id: r.id,
          title: r.title || 'Untitled chat',
          sortAt: r.updatedAt.toISOString(),
        });
      }
      for (const r of polyRecentRows) {
        const bucket = byFolder.get(r.folderId);
        if (!bucket) continue;
        const t = r.itemType as 'email' | 'event' | 'doc';
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        bucket.items.push({
          type: t,
          id: r.itemId,
          connectionId:
            t === 'email' && typeof meta.connectionId === 'string' ? meta.connectionId : undefined,
          title:
            (meta.title as string | undefined) ?? (meta.subject as string | undefined) ?? r.itemId,
          subtitle:
            (meta.subtitle as string | undefined) ?? (meta.sender as string | undefined) ?? null,
          sortAt: r.createdAt.toISOString(),
        });
      }

      const result = folders.map((f) => {
        const bucket = byFolder.get(f.id)!;
        const breakdown = bucket.breakdown;
        const itemCount =
          breakdown.tasks + breakdown.chats + breakdown.emails + breakdown.events + breakdown.docs;
        const recentItems = bucket.items.sort((a, b) => (a.sortAt < b.sortAt ? 1 : -1)).slice(0, 3);
        return { folder: f, itemCount, breakdown, recentItems };
      });

      return { folders: result };
    } finally {
      await conn.end();
    }
  }),
});
