import {
  getLabelPreviewClient,
  publicLabelPreview,
  processLabelPreview,
} from '../../lib/auto-label-preview';
import { EProviders, EPrompts, type ISubscribeBatch } from '../../types';
import { disableBrainFunction, getPrompts } from '../../lib/brain';
import { autoLabelRulesSchema } from '../../lib/auto-label-rules';
import { connectionToDriver } from '../../lib/server-utils';
import { activeConnectionProcedure, router } from '../trpc';
import { setSubscribedState } from '../../lib/utils';
import { getContext } from 'hono/context-storage';
import type { HonoContext } from '../../ctx';
import { defaultLabels } from '../../types';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

const threadIdsSchema = z
  .array(
    z
      .string()
      .max(128)
      .regex(/^[a-f0-9]+$/i),
  )
  .min(1)
  .max(20);
const previewProcedure = activeConnectionProcedure.use(({ ctx, next }) => {
  if (ctx.activeConnection.providerId !== 'google')
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Label previews need a Gmail account.' });
  return next({ ctx });
});

export const brainRouter = router({
  labelPreviewStatus: previewProcedure.query(async ({ ctx }) => {
    const client = await getLabelPreviewClient(
      ctx.activeConnection.id,
      getContext<HonoContext>().executionCtx,
    );
    return publicLabelPreview(
      await client.labelPreviewStore({
        type: 'get',
        ownerId: ctx.sessionUser.id,
        connectionId: ctx.activeConnection.id,
      }),
    );
  }),
  createLabelPreview: previewProcedure
    .input(z.object({ rules: autoLabelRulesSchema, ids: threadIdsSchema }))
    .mutation(async ({ ctx, input }) => {
      const client = await getLabelPreviewClient(
        ctx.activeConnection.id,
        getContext<HonoContext>().executionCtx,
      );
      return publicLabelPreview(
        await client.labelPreviewStore({
          rules: input.rules,
          threadIds: input.ids,
          type: 'create',
          ownerId: ctx.sessionUser.id,
          connectionId: ctx.activeConnection.id,
        }),
      );
    }),
  approveLabelPreview: previewProcedure
    .input(z.object({ jobId: z.string().uuid(), ids: threadIdsSchema }))
    .mutation(async ({ ctx, input }) => {
      const client = await getLabelPreviewClient(
        ctx.activeConnection.id,
        getContext<HonoContext>().executionCtx,
      );
      return publicLabelPreview(
        await client.labelPreviewStore({
          jobId: input.jobId,
          threadIds: input.ids,
          type: 'approve',
          ownerId: ctx.sessionUser.id,
          connectionId: ctx.activeConnection.id,
        }),
      );
    }),
  stepLabelPreview: previewProcedure
    .input(
      z.object({
        jobId: z.string().uuid(),
        id: z
          .string()
          .max(128)
          .regex(/^[a-f0-9]+$/i),
        retry: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const client = await getLabelPreviewClient(
        ctx.activeConnection.id,
        getContext<HonoContext>().executionCtx,
      );
      return processLabelPreview(
        {
          jobId: input.jobId,
          threadId: input.id,
          retry: input.retry,
          type: 'claim',
          ownerId: ctx.sessionUser.id,
          connectionId: ctx.activeConnection.id,
        },
        (action) => client.labelPreviewStore(action),
        connectionToDriver(ctx.activeConnection),
      );
    }),
  enableBrain: activeConnectionProcedure.mutation(async ({ ctx }) => {
    const connection = ctx.activeConnection as { id: string; providerId: EProviders };
    await setSubscribedState(connection.id, connection.providerId);
    await env.subscribe_queue.send({
      connectionId: connection.id,
      providerId: connection.providerId,
    } as ISubscribeBatch);
    return true;
    // return await enableBrainFunction(connection);
  }),
  disableBrain: activeConnectionProcedure.mutation(async ({ ctx }) => {
    const connection = ctx.activeConnection as { id: string; providerId: EProviders };
    return await disableBrainFunction(connection);
  }),

  generateSummary: activeConnectionProcedure
    .input(
      z.object({
        threadId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const { threadId } = input;
      let response: any[] = [];
      try {
        response = await env.VECTORIZE.getByIds([threadId]);
      } catch (error) {
        console.error('[brain.generateSummary] Vectorize error:', error);
      }
      if (response.length && response?.[0]?.metadata?.['summary']) {
        const result = response[0].metadata as { summary: string; connection: string };
        if (result.connection !== ctx.activeConnection.id) return null;
        const shortResponse = await env.AI.run('@cf/facebook/bart-large-cnn', {
          input_text: result.summary,
        });
        return {
          data: {
            short: shortResponse.summary,
          },
        };
      }
      return null;
    }),
  getState: activeConnectionProcedure.query(async ({ ctx }) => {
    const connection = ctx.activeConnection;
    const state = await env.subscribed_accounts.get(`${connection.id}__${connection.providerId}`);
    if (!state || state === 'pending') return { enabled: false };
    return { enabled: true };
  }),
  getLabels: activeConnectionProcedure.output(autoLabelRulesSchema).query(async ({ ctx }) => {
    const stored = await env.connection_labels.get(ctx.activeConnection.id);
    // A missing record uses the same defaults as the worker. An empty list is deliberate.
    return autoLabelRulesSchema.parse(stored === null ? defaultLabels : JSON.parse(stored));
  }),
  getPrompts: activeConnectionProcedure.query(async ({ ctx }) => {
    const connection = ctx.activeConnection;
    return await getPrompts({ connectionId: connection.id });
  }),
  updatePrompt: activeConnectionProcedure
    .input(
      z.object({
        promptType: z.nativeEnum(EPrompts),
        content: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const connection = ctx.activeConnection;

      const promptName = `${connection.id}-${input.promptType}`;

      await env.prompts_storage.put(promptName, input.content);

      return { success: true };
    }),
  updateLabels: activeConnectionProcedure
    .input(
      z.object({
        labels: autoLabelRulesSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const connection = ctx.activeConnection;
      const labels = autoLabelRulesSchema.parse(input.labels);

      await env.connection_labels.put(connection.id, JSON.stringify(labels));
      return { success: true };
    }),
});
