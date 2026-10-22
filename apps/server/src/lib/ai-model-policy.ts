import { normalizeAITextModel, type AITextModelId } from '@zero/shared';
import { guardedAiFetch } from './ai-provider-fetch';
import { createOpenAI } from '@ai-sdk/openai';
import type { UserSettings } from './schemas';
import type { LanguageModel } from 'ai';
import { env } from '../env';

export type AiTask =
  | 'chat'
  | 'compose'
  | 'title'
  | 'summary'
  | 'search'
  | 'classification'
  | 'extraction'
  | 'research'
  | 'meeting'
  | 'profile';
export const AI_MAX_INPUT_BYTES = 64_000;
export const AI_MAX_OUTPUT_TOKENS = 8192;
export const AI_MAX_STEPS = 5;

export function taskModelId(task: AiTask): AITextModelId {
  return task === 'chat' || task === 'meeting' ? 'anthropic/claude-haiku-5-5' : 'openai/gpt-6-luna';
}

export function modelEffort(model: string, task: AiTask): 'low' | 'medium' | 'high' {
  if (model.includes('gpt-6.1-sol')) return 'low';
  if (model.includes('haiku')) return 'medium';
  return ['summary', 'classification', 'extraction', 'profile', 'research'].includes(task)
    ? 'high'
    : 'low';
}

export function taskGenerationOptions(_task: AiTask) {
  return { maxTokens: AI_MAX_OUTPUT_TOKENS, maxRetries: 0 } as const;
}

export function createCloudModel(
  modelId: string | undefined,
  task: AiTask,
  userId?: string,
): LanguageModel {
  const id = normalizeAITextModel(modelId);
  const bare = id.split('/')[1]!;
  const effort = modelEffort(id, task);
  if (id.startsWith('openai/')) {
    if (!env.OPENAI_API_KEY) throw new Error('AI_OPENAI_NOT_CONFIGURED');
    const openai = createOpenAI({
      apiKey: env.OPENAI_API_KEY,
      fetch: guardedAiFetch({ userId, model: id, effort, responses: true }),
    });
    // GPT-6 tool calls with reasoning require Responses, including Luna low/high.
    return openai.responses(bare);
  }
  const apiKey = env.OPENROUTER_API_SECRET ?? env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('AI_OPENROUTER_NOT_CONFIGURED');
  return createOpenAI({
    apiKey,
    baseURL: 'https://openrouter.ai/api/v1',
    fetch: guardedAiFetch({ userId, model: id, effort, responses: false }),
  })('anthropic/claude-haiku-5.5');
}

export function resolveTaskModel(
  task: AiTask,
  userId?: string,
  settings?: Partial<UserSettings>,
): LanguageModel {
  if (settings?.aiProvider === 'ollama') {
    if (!settings.aiModel) throw new Error('AI_LOCAL_MODEL_REQUIRED');
    // Explicit local operation never uses cloud credits or silently falls back.
    return createOpenAI({
      baseURL: `${settings.ollamaBaseUrl || 'http://localhost:11434'}/v1`,
      apiKey: 'ollama',
    })(settings.aiModel);
  }
  return createCloudModel(taskModelId(task), task, userId);
}
