import { describe, expect, it, vi } from 'vitest';

// Import only the pure metering function. Never initialize a real driver,
// billing client, Hono context or provider connection in these arithmetic checks.
vi.mock('./server-utils', () => ({ getActiveConnection: vi.fn(), getZeroDB: vi.fn() }));
vi.mock('../routes/agent/tools', () => ({ tools: vi.fn() }));
vi.mock('./ai-spend', () => ({ reserveAiSpend: vi.fn() }));
vi.mock('../env', () => ({ env: {} }));

import { realtimeUsageUsd, VOICE_LIMITS } from './ai-voice-relay';

const usage = (inputAudio = 0, inputText = 0, outputAudio = 0, outputText = 0) => ({
  input_tokens: inputAudio + inputText,
  output_tokens: outputAudio + outputText,
  input_token_details: { audio_tokens: inputAudio, text_tokens: inputText },
  output_token_details: { audio_tokens: outputAudio, text_tokens: outputText },
});

describe('realtime voice cost metering', () => {
  it('charges each modality at its own noncached rate', () => {
    expect(realtimeUsageUsd(usage(1_000, 2_000, 400, 100))).toBeCloseTo(0.01944, 10);
    expect(realtimeUsageUsd(usage())).toBe(0);
  });

  it('does not deduct an unverified cache discount from the safe charge', () => {
    const value = usage(1_000, 2_000, 400, 100);
    Object.assign(value.input_token_details, {
      cached_tokens: 2_000,
      cached_tokens_details: { audio_tokens: 1_000, text_tokens: 1_000 },
    });
    expect(realtimeUsageUsd(value)).toBeCloseTo(0.01944, 10);
  });

  it('rejects missing, negative, fractional and nonfinite token counts', () => {
    for (const invalid of [null, {}, { ...usage(), input_tokens: undefined }]) {
      expect(() => realtimeUsageUsd(invalid)).toThrow();
    }
    for (const count of [-1, 0.5, NaN, Infinity]) {
      const invalid = usage();
      invalid.input_tokens = count;
      invalid.input_token_details.audio_tokens = count;
      expect(() => realtimeUsageUsd(invalid)).toThrow();
    }
  });

  it('rejects unknown image spend, inconsistent totals and output over the admitted cap', () => {
    const image = usage();
    Object.assign(image.input_token_details, { image_tokens: 1 });
    expect(() => realtimeUsageUsd(image)).toThrow();
    expect(() => realtimeUsageUsd({ ...usage(1, 2), input_tokens: 4 })).toThrow();
    expect(() => realtimeUsageUsd({ ...usage(0, 0, 1, 2), output_tokens: 4 })).toThrow();
    expect(() => realtimeUsageUsd(usage(0, 0, VOICE_LIMITS.outputTokens + 1))).toThrow();
    expect(realtimeUsageUsd(usage(0, 0, VOICE_LIMITS.outputTokens))).toBeCloseTo(0.01024, 10);
  });

  it('keeps all admitted responses and transcriptions below the session ceiling', () => {
    const responseMaximum =
      (VOICE_LIMITS.conversationTokens * 10 +
        VOICE_LIMITS.configurationBytes * 0.6 +
        VOICE_LIMITS.outputTokens * 20) /
      1_000_000;
    const transcriptionMaximum = (16_000 * 1.25 + 2_000 * 5) / 1_000_000;
    const totalMaximum =
      VOICE_LIMITS.responses * responseMaximum + VOICE_LIMITS.transcriptions * transcriptionMaximum;
    expect(totalMaximum).toBeCloseTo(4.3888, 10);
    expect(totalMaximum).toBeLessThan(VOICE_LIMITS.maximumUsd);
  });
});
