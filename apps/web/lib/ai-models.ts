import { normalizeAITextModel } from '@zero/shared';

export type AISelectionProvider = 'auto' | 'openai' | 'anthropic' | 'openrouter' | 'ollama';

/** Keep saved cloud preferences aligned with the common catalog without changing local models. */
export function normalizeAISelection(
  provider: string = 'auto',
  modelId: string = '',
): { provider: AISelectionProvider; modelId: string } {
  if (provider === 'ollama') return { provider, modelId };
  if (provider === 'auto') return { provider, modelId: '' };

  const id = normalizeAITextModel(modelId);
  return {
    provider:
      provider === 'openrouter' ? provider : id.startsWith('openai/') ? 'openai' : 'anthropic',
    modelId: id,
  };
}
