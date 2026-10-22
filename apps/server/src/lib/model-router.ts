import { resolveModel, type AIProvider } from './ai-model-resolver';
import { resolveTaskModel, type AiTask } from './ai-model-policy';
import type { LanguageModel } from 'ai';
import type { ZeroEnv } from '../env';

export type TaskType = 'chat' | 'compose' | 'title' | 'summary' | 'search';

export function routeModel(
  taskType: TaskType,
  provider: AIProvider,
  modelId: string,
  ollamaBaseUrl: string,
  env: ZeroEnv,
): LanguageModel {
  if (provider === 'ollama' || taskType === 'chat')
    return resolveModel({ provider, modelId, ollamaBaseUrl, env });
  return resolveTaskModel(taskType as AiTask);
}
