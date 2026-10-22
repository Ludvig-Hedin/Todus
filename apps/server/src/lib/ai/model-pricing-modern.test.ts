import { calculateAICostUsd } from './model-pricing';
import { expect, it } from 'vitest';

it('prices every approved model and its long-context tier', () => {
  expect(calculateAICostUsd('openai/gpt-6-luna', 2000, 200)).toBeCloseTo(0.0003);
  expect(calculateAICostUsd('anthropic/claude-haiku-5-5', 100001, 1000)).toBeCloseTo(0.0525005);
  expect(calculateAICostUsd('openai/gpt-6.1-sol', 1050000, 8192)).toBeCloseTo(4.32288);
});
