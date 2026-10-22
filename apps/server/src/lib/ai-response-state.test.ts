import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('./ai-spend', () => ({
  currentAiUserId: (owner?: string) => {
    if (!owner) throw new Error('AI_USER_REQUIRED');
    return owner;
  },
}));
vi.mock('../env', () => ({
  env: {
    AI_SPEND_GUARD: {
      idFromName: () => 'app',
      get: () => ({ getResponseState: mocks.get, putResponseState: mocks.put }),
    },
  },
}));
import { restoreResponseState, saveResponseState } from './ai-response-state';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(null);
});
it('replays opaque reasoning once across multiple tool calls in the same provider response', async () => {
  const state = [
    { id: 'reason', type: 'reasoning', encrypted_content: 'opaque' },
    { id: 'fc1', type: 'function_call', call_id: 'a' },
    { id: 'fc2', type: 'function_call', call_id: 'b' },
  ];
  mocks.get.mockResolvedValue(state);
  const input = [
    { role: 'user', content: 'Look up both' },
    state[1],
    state[2],
    { type: 'function_call_output', call_id: 'a', output: 'ok' },
    { type: 'function_call_output', call_id: 'b', output: 'ok' },
  ];
  const output = await restoreResponseState(input, 'luna', 'owner');
  expect(output).toEqual([input[0], ...state, ...input.slice(3)]);
  await saveResponseState(state, 'luna', 'owner');
  expect(mocks.put).toHaveBeenCalledWith('ai-response:owner:luna:a', state);
});
it('allows completed historical tool calls after a model switch but rejects missing active state', async () => {
  const old = { type: 'function_call', call_id: 'old' };
  const history = [
    old,
    { type: 'function_call_output', call_id: 'old', output: 'done' },
    { role: 'user', content: 'Next question' },
  ];
  expect(await restoreResponseState(history, 'sol', 'owner')).toEqual(history);
  await expect(restoreResponseState([history[2], old], 'sol', 'owner')).rejects.toThrow(
    'AI_RESPONSE_STATE_EXPIRED',
  );
});
