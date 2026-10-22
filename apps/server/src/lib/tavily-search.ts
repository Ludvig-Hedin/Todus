import { withAiSpend } from './ai-spend';
import { env } from '../env';
import { z } from 'zod';

const resultSchema = z.object({
  title: z.string().max(2000),
  url: z.string().url().max(4000),
  content: z.string().max(100000).default(''),
});
const responseSchema = z.object({ results: z.array(resultSchema).max(20) });

/** One basic search, at most five sources, no generated answer or paid auto-upgrade. */
export async function tavilySearch(query: string, userId?: string) {
  const cleanQuery = z.string().trim().min(1).max(2000).parse(query);
  if (!env.TAVILY_API_KEY) throw new Error('Web search is not configured.');
  return withAiSpend({ userId, kind: 'search', maxCostUsd: 0.008 }, async () => {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.TAVILY_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: cleanQuery,
        search_depth: 'basic',
        auto_parameters: false,
        max_results: 5,
        include_answer: false,
        include_raw_content: false,
        include_images: false,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Web search failed (${response.status}).`);
    const parsed = responseSchema.parse(await response.json());
    const results = parsed.results
      .filter((result) => /^https?:\/\//i.test(result.url))
      .slice(0, 5)
      .map((result) => ({
        title: result.title.slice(0, 300),
        url: result.url,
        content: result.content.slice(0, 4000),
      }));
    return { query: cleanQuery, results };
  });
}

export function tavilySearchContext(result: Awaited<ReturnType<typeof tavilySearch>>): string {
  return JSON.stringify(result);
}
