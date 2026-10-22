import { reserveAiSpend } from '../../../lib/ai-spend';
import { activeDriverProcedure } from '../../trpc';
import { toByteArray } from 'base64-js';
import { env } from '../../../env';
import { z } from 'zod';

const MAX_AUDIO_SECONDS = 60;
const MAX_AUDIO_BYTES = MAX_AUDIO_SECONDS * 48_000 * 2 + 1_024;
const MAX_AUDIO_BASE64_LENGTH = Math.ceil(MAX_AUDIO_BYTES / 3) * 4;

/** Validate decoded PCM sample count rather than trusting upload duration or compressed bytes. */
export function pcmWavDurationSeconds(bytes: Uint8Array): number {
  const invalid = () =>
    new Error('Upload a valid uncompressed PCM WAV recording of at most 60 seconds.');
  if (bytes.length < 44 || bytes.length > MAX_AUDIO_BYTES) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || view.getUint32(4, true) !== bytes.length - 8)
    throw invalid();
  let byteRate = 0;
  let blockAlign = 0;
  let dataBytes = 0;
  let hasFormat = false;
  let hasData = false;
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw invalid();
    const kind = tag(offset);
    const length = view.getUint32(offset + 4, true);
    const content = offset + 8;
    const next = content + length + (length % 2);
    if (next > bytes.length) throw invalid();
    if (kind === 'fmt ') {
      // PCM16 mono only. A fixed representation makes duration and its maximum
      // provider charge provable before opening a paid request.
      if (hasFormat || hasData || length !== 16) throw invalid();
      const encoding = view.getUint16(content, true);
      const channels = view.getUint16(content + 2, true);
      const rate = view.getUint32(content + 4, true);
      byteRate = view.getUint32(content + 8, true);
      blockAlign = view.getUint16(content + 12, true);
      const bits = view.getUint16(content + 14, true);
      if (
        encoding !== 1 ||
        channels !== 1 ||
        bits !== 16 ||
        rate < 8_000 ||
        rate > 48_000 ||
        blockAlign !== 2 ||
        byteRate !== rate * blockAlign
      )
        throw invalid();
      hasFormat = true;
    } else if (kind === 'data') {
      if (!hasFormat || hasData || length === 0 || length % blockAlign !== 0) throw invalid();
      dataBytes = length;
      hasData = true;
    } else {
      // Reject ancillary/duplicate payload and trailing bytes, including RIFF
      // playlists or alternate audio streams whose duration wasn't validated.
      throw invalid();
    }
    offset = next;
  }
  if (!hasFormat || !hasData || offset !== bytes.length) throw invalid();
  const seconds = dataBytes / byteRate;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_AUDIO_SECONDS) throw invalid();
  return seconds;
}

export const transcribeAudio = activeDriverProcedure
  .input(
    z.object({
      audioBase64: z
        .string()
        .min(1)
        .max(MAX_AUDIO_BASE64_LENGTH + 64),
      mimeType: z.enum(['audio/wav', 'audio/x-wav', 'audio/wave']).optional(),
      language: z
        .string()
        .regex(/^[a-z]{2,3}$/)
        .optional(),
    }),
  )
  .mutation(async ({ input, ctx }) => {
    if (!env.OPENAI_API_KEY) throw new Error('OpenAI API key not configured.');
    const payload = input.audioBase64.startsWith('data:')
      ? input.audioBase64.replace(/^data:audio\/(?:wav|x-wav|wave);base64,/, '')
      : input.audioBase64;
    if (
      payload.length === 0 ||
      payload.length > MAX_AUDIO_BASE64_LENGTH ||
      payload.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)
    ) {
      throw new Error('Invalid audio payload. Upload uncompressed PCM WAV.');
    }
    let bytes: Uint8Array;
    try {
      bytes = toByteArray(payload);
    } catch {
      throw new Error('Invalid audio payload.');
    }
    pcmWavDurationSeconds(bytes);
    const formData = new FormData();
    formData.append('file', new Blob([bytes], { type: 'audio/wav' }), 'assistant-input.wav');
    // GPT-Transcribe stays a candidate until its extra cost is justified by
    // measured transcript quality, as agreed in the approved model plan.
    formData.append('model', 'gpt-4o-mini-transcribe-2025-12-15');
    if (input.language) formData.append('language', input.language);

    const reservation = await reserveAiSpend({
      userId: ctx.sessionUser.id,
      kind: 'transcription',
      // Pin the documented snapshot's 16k input / 2k output ceilings. Reserve
      // its full token maximum ($1.25/$5 per million), then settle actual usage.
      // Duration alone cannot bound hallucinated output on a silent recording.
      maxCostUsd: (16_000 * 1.25) / 1_000_000 + (2_000 * 5) / 1_000_000,
    });
    let actualCost: number | undefined;
    try {
      const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: formData,
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok)
        throw new Error(`Transcription failed (${response.status}). Please try again.`);
      const result = (await response.json()) as {
        text?: string;
        usage?: { type?: string; input_tokens?: number; output_tokens?: number };
      };
      const inputTokens = result.usage?.input_tokens;
      const outputTokens = result.usage?.output_tokens;
      if (
        result.usage?.type === 'tokens' &&
        Number.isSafeInteger(inputTokens) &&
        Number.isSafeInteger(outputTokens) &&
        inputTokens! >= 0 &&
        inputTokens! <= 16_000 &&
        outputTokens! >= 0 &&
        outputTokens! <= 2_000
      ) {
        actualCost = (inputTokens! * 1.25) / 1_000_000 + (outputTokens! * 5) / 1_000_000;
      }
      if (typeof result.text !== 'string')
        throw new Error('Transcription provider returned no transcript.');
      return { text: result.text.trim() };
    } finally {
      await reservation.settle(actualCost);
    }
  });
