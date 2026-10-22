import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ reserve: vi.fn(), fetch: vi.fn() }));
vi.mock('../../trpc', () => ({
  activeDriverProcedure: { input: () => ({ mutation: (run: unknown) => run }) },
}));
vi.mock('../../../lib/ai-spend', () => ({ reserveAiSpend: mocks.reserve }));
vi.mock('../../../env', () => ({ env: { OPENAI_API_KEY: 'test-only' } }));
import { pcmWavDurationSeconds, transcribeAudio } from './transcribeAudio';
function wav(seconds = 1, sampleRate = 24000) {
  const size = seconds * sampleRate * 2;
  const bytes = new Uint8Array(44 + size);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  tag(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, size, true);
  return bytes;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
});
describe('bounded recorded audio', () => {
  it('accepts the exact60-second mono PCM boundary and rejects one extra sample', () => {
    expect(pcmWavDurationSeconds(wav(60))).toBe(60);
    const bytes = wav(60 + 1 / 24000);
    expect(() => pcmWavDurationSeconds(bytes)).toThrow();
  });
  it('rejects compressed/stereo audio and inconsistent headers', () => {
    for (const [offset, value] of [
      [20, 3],
      [22, 2],
      [32, 4],
      [34, 8],
    ]) {
      const bytes = wav();
      new DataView(bytes.buffer).setUint16(offset, value, true);
      expect(() => pcmWavDurationSeconds(bytes)).toThrow();
    }
    const bytes = wav();
    new DataView(bytes.buffer).setUint32(4, 1, true);
    expect(() => pcmWavDurationSeconds(bytes)).toThrow();
  });
  it('rejects truncated or trailing chunks', () => {
    const bytes = wav();
    expect(() => pcmWavDurationSeconds(bytes.slice(0, -2))).toThrow();
    const trailing = new Uint8Array(bytes.length + 8);
    trailing.set(bytes);
    new DataView(trailing.buffer).setUint32(4, trailing.length - 8, true);
    expect(() => pcmWavDurationSeconds(trailing)).toThrow();
  });
  it('rejects malformed payload before reservation or provider access', async () => {
    const execute = transcribeAudio as unknown as (args: {
      input: { audioBase64: string };
      ctx: { sessionUser: { id: string } };
    }) => Promise<unknown>;
    await expect(
      execute({ input: { audioBase64: 'not base64' }, ctx: { sessionUser: { id: 'owner' } } }),
    ).rejects.toThrow('Invalid audio payload');
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
