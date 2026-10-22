import { restoreResponseState, saveResponseState } from './ai-response-state';
import { AI_MAX_INPUT_BYTES, AI_MAX_OUTPUT_TOKENS } from './ai-model-policy';
import { calculateAICostUsd } from './ai/model-pricing';
import { reserveAiSpend } from './ai-spend';

type Options = {
  userId?: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  responses: boolean;
};

/** Bound and reserve every provider round, including SDK tool continuations. */
export function guardedAiFetch(options: Options): typeof fetch {
  return async (input, init) => {
    init?.signal?.throwIfAborted();
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (options.responses)
      body.input = await restoreResponseState(body.input, options.model, options.userId);
    const serialized = JSON.stringify(body);
    const hasMedia =
      /"(?:image_url|input_image|input_file|file_id|file_data|encrypted_content)"/.test(serialized);
    // Media URL length is not a token bound. Reserve the complete context liability.
    // Exclude inline image bytes from the text bound without removing provider input.
    const textOnly = serialized
      .replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '[image]')
      .replace(/"encrypted_content":"[^"]*"/g, '"encrypted_content":"[opaque]"');
    const inputBytes = new TextEncoder().encode(textOnly).byteLength;
    if (inputBytes > AI_MAX_INPUT_BYTES) throw new Error('AI_CONTEXT_LIMIT');
    if (serialized.length > 17_000_000) throw new Error('AI_ATTACHMENT_LIMIT');
    delete body.temperature;
    delete body.top_p;
    delete body.top_k;
    delete body.max_completion_tokens;
    const requestedOutput = Number(
      body.max_output_tokens ?? body.max_tokens ?? AI_MAX_OUTPUT_TOKENS,
    );
    const output =
      Number.isFinite(requestedOutput) && requestedOutput > 0
        ? Math.min(AI_MAX_OUTPUT_TOKENS, Math.floor(requestedOutput))
        : AI_MAX_OUTPUT_TOKENS;
    if (options.responses) {
      delete body.max_tokens;
      body.max_output_tokens = output;
      body.reasoning = { effort: options.effort };
      body.store = false;
      body.include = ['reasoning.encrypted_content'];
      body.service_tier = 'default';
      if (Array.isArray(body.tools))
        body.tools = body.tools.map((tool) => {
          if (!tool || typeof tool !== 'object') return tool;
          const definition = tool as Record<string, unknown>;
          return definition.type === 'function' ? { ...definition, strict: false } : definition;
        });
    } else {
      body.max_tokens = output;
      body.reasoning = { effort: options.effort };
      body.provider = { require_parameters: true, allow_fallbacks: false };
      if (body.stream === true) body.stream_options = { include_usage: true };
    }
    const maximum = calculateAICostUsd(options.model, hasMedia ? 1_050_000 : inputBytes, output);
    const reservation = await reserveAiSpend({
      userId: options.userId,
      kind: 'text',
      maxCostUsd: maximum,
    });
    const abort = new AbortController();
    const cancel = () => abort.abort(init?.signal?.reason);
    if (init?.signal?.aborted) cancel();
    init?.signal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => abort.abort(new Error('AI_TIME_LIMIT')), 120_000);
    let usageCost: number | undefined;
    let outputItems: Record<string, unknown>[] = [];
    const inspect = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const data = value as Record<string, unknown>;
      const record = (item: unknown): Record<string, unknown> | undefined =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : undefined;
      const result = record(data.response);
      if (Array.isArray(data.output))
        outputItems = data.output.filter((item): item is Record<string, unknown> =>
          Boolean(record(item)),
        );
      if (Array.isArray(result?.output))
        outputItems = result.output.filter((item): item is Record<string, unknown> =>
          Boolean(record(item)),
        );
      if (data.type === 'response.output_item.done' && record(data.item))
        outputItems.push(record(data.item)!);
      const usage = record(data.usage ?? result?.usage);
      if (usage) {
        const prompt = usage.input_tokens ?? usage.prompt_tokens;
        const completion = usage.output_tokens ?? usage.completion_tokens;
        if (
          typeof prompt === 'number' &&
          prompt >= 0 &&
          typeof completion === 'number' &&
          completion >= 0 &&
          Number.isFinite(prompt) &&
          Number.isFinite(completion)
        ) {
          usageCost = calculateAICostUsd(options.model, prompt, completion);
        }
      }
    };
    const finish = async () => {
      clearTimeout(timeout);
      init?.signal?.removeEventListener('abort', cancel);
      await reservation.settle(usageCost);
      if (options.responses && outputItems.length)
        await saveResponseState(outputItems, options.model, options.userId);
    };
    try {
      const response = await fetch(input, {
        ...init,
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) usageCost = 0;
      if (!response.ok || !response.body) {
        await finish();
        return response;
      }
      if (!response.headers.get('content-type')?.includes('text/event-stream')) {
        const text = await response.text();
        try {
          inspect(JSON.parse(text));
        } catch {
          /* Retain conservative charge. */
        }
        await finish();
        return new Response(text, { status: response.status, headers: response.headers });
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              pending += decoder.decode(chunk.value, { stream: true });
              const lines = pending.split('\n');
              pending = lines.pop() ?? '';
              for (const line of lines)
                if (line.startsWith('data:')) {
                  try {
                    inspect(JSON.parse(line.slice(5).trim()));
                  } catch {
                    /* SSE terminator. */
                  }
                }
              controller.enqueue(chunk.value);
            }
            await finish();
            controller.close();
          } catch (error) {
            abort.abort();
            await finish();
            controller.error(error);
          }
        },
        async cancel() {
          abort.abort();
          await reader.cancel();
          await finish();
        },
      });
      return new Response(stream, { status: response.status, headers: response.headers });
    } catch (error) {
      await finish();
      throw error;
    }
  };
}
