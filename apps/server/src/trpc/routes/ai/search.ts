import {
  GmailSearchAssistantSystemPrompt,
  OutlookSearchAssistantSystemPrompt,
} from '../../../lib/prompts';
import { buildAIProfilePrompt } from '../../../lib/ai-profile';
import { activeDriverProcedure } from '../../trpc';
import { resolveTaskModel, taskGenerationOptions } from '../../../lib/ai-model-policy';
import { generateObject } from 'ai';
import { z } from 'zod';
import { getZeroDB } from '../../../lib/server-utils';

export const generateSearchQuery = activeDriverProcedure
  .input(z.object({ query: z.string().trim().min(1).max(4000) }))
  .mutation(async ({ input, ctx }) => {
    const {
      activeConnection: { providerId },
    } = ctx;
    const systemPrompt =
      providerId === 'google'
        ? GmailSearchAssistantSystemPrompt()
        : providerId === 'microsoft'
          ? OutlookSearchAssistantSystemPrompt()
          : '';

    const zeroDB = await getZeroDB(ctx.sessionUser.id);
    const settings = await zeroDB.findUserSettings();
    const sharedAIProfilePrompt = buildAIProfilePrompt(settings?.settings);
    const systemPromptWithProfile = sharedAIProfilePrompt
      ? `${sharedAIProfilePrompt}\n\n${systemPrompt}`
      : systemPrompt;

    const result = await generateObject({
      model: resolveTaskModel('search', ctx.sessionUser.id, settings?.settings),
      ...taskGenerationOptions('search'),
      system: systemPromptWithProfile,
      prompt: input.query,
      schema: z.object({
        query: z.string(),
      }),
      output: 'object',
    });

    return result.object;
  });
