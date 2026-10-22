import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  resolve: vi.fn(() => ({ selected: true })),
  task: vi.fn(() => ({ task: true })),
}));
vi.mock('./ai-model-resolver', () => ({ resolveModel: mocks.resolve }));
vi.mock('./ai-model-policy', () => ({ resolveTaskModel: mocks.task }));
import { routeModel } from './model-router';
import type { ZeroEnv } from '../env';

describe('common AI routing', () => {
  it('preserves a chosen cloud chat model', () => {
    routeModel('chat', 'openrouter', 'openai/gpt-6.1-sol', '', {} as ZeroEnv);
    expect(mocks.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: 'openai/gpt-6.1-sol' }),
    );
  });
  it('uses central task policy for small cloud work', () => {
    routeModel('summary', 'anthropic', 'legacy-model', '', {} as ZeroEnv);
    expect(mocks.task).toHaveBeenCalledWith('summary');
  });
  it('keeps explicit local work on the local runtime', () => {
    routeModel('compose', 'ollama', 'qwen', 'http://localhost:11434', {} as ZeroEnv);
    expect(mocks.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'ollama', modelId: 'qwen' }),
    );
  });
});
