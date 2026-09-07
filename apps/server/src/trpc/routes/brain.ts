import { EProviders, EPrompts, type ISubscribeBatch } from '../../types';
import { disableBrainFunction, getPrompts } from '../../lib/brain';
import { autoLabelRulesSchema } from '../../lib/auto-label-rules';
import { activeConnectionProcedure, router } from '../trpc';
import { setSubscribedState } from '../../lib/utils';
import { defaultLabels } from '../../types';
import { env } from '../../env';
import { z } from 'zod';

export const brainRouter = router({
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
