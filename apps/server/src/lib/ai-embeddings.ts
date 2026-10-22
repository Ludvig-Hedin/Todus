import { reserveAiSpend } from './ai-spend';
import { env } from '../env';
import { z } from 'zod';

export const AI_EMBEDDING_MODEL = 'text-embedding-3-small';
export const AI_EMBEDDING_DIMENSIONS = 1024;
const MAX_INPUT_BYTES = 8192;
const INPUT_USD_PER_TOKEN = 0.02 / 1_000_000;
const responseSchema = z.object({
  model: z.literal(AI_EMBEDDING_MODEL),
  data: z
    .array(
      z.object({
        index: z.literal(0),
        embedding: z.array(z.number().finite()).length(AI_EMBEDDING_DIMENSIONS),
      }),
    )
    .length(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative() }),
});

/** Query and index writers must use the same model, dimensions and separate v2 indexes. */
export async function createAiEmbedding(
  text: string,
  userId: string,
  signal?: AbortSignal,
): Promise<number[]> {
  const input = text.trim();
  const inputBytes = new TextEncoder().encode(input).byteLength;
  if (!inputBytes || inputBytes > MAX_INPUT_BYTES) throw new Error('AI_EMBEDDING_INPUT_LIMIT');
  if (!userId) throw new Error('AI_USER_REQUIRED');
  if (!env.OPENAI_API_KEY) throw new Error('AI_OPENAI_NOT_CONFIGURED');
  signal?.throwIfAborted();
  // UTF-8 bytes bound token count conservatively, including non-English text.
  const reservation = await reserveAiSpend({
    userId,
    kind: 'embedding',
    maxCostUsd: inputBytes * INPUT_USD_PER_TOKEN,
  });
  const abort = new AbortController();
  const cancel = () => abort.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timeout = setTimeout(() => abort.abort(new Error('AI_EMBEDDING_TIME_LIMIT')), 10000);
  let actualCost: number | undefined;
  try {
    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: AI_EMBEDDING_MODEL,
        input,
        dimensions: AI_EMBEDDING_DIMENSIONS,
        encoding_format: 'float',
      }),
      signal: abort.signal,
    });
    if (!response.ok) throw new Error(`AI_EMBEDDING_PROVIDER_ERROR_${response.status}`);
    const parsed = responseSchema.parse(await response.json());
    actualCost = parsed.usage.prompt_tokens * INPUT_USD_PER_TOKEN;
    return parsed.data[0]!.embedding;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
    await reservation.settle(actualCost);
  }
}
