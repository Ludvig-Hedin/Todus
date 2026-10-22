export const AI_TEXT_MODELS = [
  { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna' },
  { id: 'anthropic/claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol' },
] as const;

export type AITextModelId = (typeof AI_TEXT_MODELS)[number]['id'];
export const DEFAULT_AI_MODEL: AITextModelId = 'anthropic/claude-haiku-5-5';

export function normalizeAITextModel(model: string | undefined): AITextModelId {
  if (model === 'anthropic/claude-haiku-5.5' || model === 'claude-haiku-5.5')
    return 'anthropic/claude-haiku-5-5';
  return (
    AI_TEXT_MODELS.find((entry) => entry.id === model || entry.id.split('/')[1] === model)?.id ??
    DEFAULT_AI_MODEL
  );
}
