import {
  generateText,
  streamText,
  jsonSchema,
  type AssistantContent,
  type CoreMessage,
  type CoreUserMessage,
  type FinishReason,
  type ToolChoice,
  type ToolSet,
} from 'ai';
import { AI_MAX_OUTPUT_TOKENS, createCloudModel, type AiTask } from './ai-model-policy';
import { z } from 'zod';

const callSchema = z.object({
  id: z.string().min(1),
  type: z.literal('function').optional(),
  function: z.object({ name: z.string().min(1), arguments: z.string() }),
});
const messageSchema = z.object({
  role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']),
  content: z.unknown().optional(),
  tool_calls: z.array(callSchema).optional(),
  tool_call_id: z.string().optional(),
  name: z.string().optional(),
});
const requestSchema = z.object({
  model: z.string().optional(),
  messages: z.array(messageSchema).min(1),
  stream: z.boolean().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  max_output_tokens: z.number().int().positive().optional(),
  tools: z
    .array(
      z.object({
        type: z.literal('function'),
        function: z.object({
          name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
          description: z.string().optional(),
          parameters: z.record(z.unknown()),
        }),
      }),
    )
    .max(128)
    .optional(),
  tool_choice: z
    .union([
      z.enum(['auto', 'none', 'required']),
      z.object({ type: z.literal('function'), function: z.object({ name: z.string() }) }),
    ])
    .optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).optional(),
});

type InputMessage = z.infer<typeof messageSchema>;
class CompatibilityError extends Error {}

function inputError(): never {
  throw new CompatibilityError('AI_REQUEST_INVALID');
}
function parseArguments(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return inputError();
  }
}

function toolResult(content: unknown): unknown {
  if (typeof content !== 'string') return content ?? '';
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

function userContent(content: unknown): CoreUserMessage['content'] {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return inputError();
  return content.map((value) => {
    if (!value || typeof value !== 'object') return inputError();
    const part = value as Record<string, unknown>;
    if (part.type === 'text' && typeof part.text === 'string')
      return { type: 'text', text: part.text };
    if (part.type === 'image_url') {
      const image = z
        .object({ url: z.string().url(), detail: z.enum(['auto', 'low', 'high']).optional() })
        .parse(part.image_url);
      const url = new URL(image.url);
      if (!['https:', 'http:', 'data:'].includes(url.protocol)) return inputError();
      if (url.protocol === 'data:' && !image.url.startsWith('data:image/')) return inputError();
      return {
        type: 'image',
        image: url,
        ...(image.detail ? { providerOptions: { openai: { imageDetail: image.detail } } } : {}),
      };
    }
    if (part.type === 'file') {
      const file = z
        .object({ file_data: z.string(), filename: z.string().optional() })
        .parse(part.file);
      const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(file.file_data);
      if (!match) return inputError();
      return { type: 'file', data: match[2]!, mimeType: match[1]!, filename: file.filename };
    }
    // Audio, unknown media and file IDs must fail before a paid call, never disappear.
    throw new CompatibilityError('AI_MEDIA_UNSUPPORTED');
  });
}

function plainText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  const parts = userContent(content);
  if (typeof parts === 'string') return parts;
  return parts
    .map((part) => {
      if (part.type !== 'text') throw new CompatibilityError('AI_MEDIA_UNSUPPORTED');
      return part.text;
    })
    .join('');
}

function coreMessages(messages: InputMessage[]): CoreMessage[] {
  const names = new Map<string, string>();
  return messages.map((message): CoreMessage => {
    if (message.role === 'system' || message.role === 'developer') {
      return { role: 'system', content: plainText(message.content) };
    }
    if (message.role === 'user') return { role: 'user', content: userContent(message.content) };
    if (message.role === 'tool') {
      const id = message.tool_call_id;
      const name = id && (names.get(id) ?? message.name);
      if (!id || !name) return inputError();
      return {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: id,
            toolName: name,
            result: toolResult(
              Array.isArray(message.content) ? plainText(message.content) : message.content,
            ),
          },
        ],
      };
    }
    const content: Exclude<AssistantContent, string> = [];
    const text = plainText(message.content);
    if (text) content.push({ type: 'text', text });
    for (const call of message.tool_calls ?? []) {
      names.set(call.id, call.function.name);
      content.push({
        type: 'tool-call',
        toolCallId: call.id,
        toolName: call.function.name,
        args: parseArguments(call.function.arguments),
      });
    }
    return { role: 'assistant', content };
  });
}

function finishReason(reason: FinishReason) {
  if (reason === 'tool-calls') return 'tool_calls';
  if (reason === 'content-filter') return 'content_filter';
  return reason === 'length' ? 'length' : 'stop';
}
function usage(value: { promptTokens: number; completionTokens: number }) {
  return {
    prompt_tokens: value.promptTokens,
    completion_tokens: value.completionTokens,
    total_tokens: value.promptTokens + value.completionTokens,
  };
}
function errorPayload(error: unknown) {
  const message =
    error instanceof CompatibilityError
      ? error.message
      : error instanceof Error && /^AI_[A-Z_]+$/.test(error.message)
        ? error.message
        : error instanceof Error && error.name === 'AbortError'
          ? 'AI_REQUEST_ABORTED'
          : 'AI_PROVIDER_ERROR';
  return { type: 'error', error: { type: message, message } };
}

/** One budgeted SDK call; tool execution stays in the existing client/crew loop. */
export async function completionResponse(
  body: unknown,
  userId: string,
  signal?: AbortSignal,
  task: AiTask = 'chat',
): Promise<Response> {
  const abort = new AbortController();
  const cancel = () => abort.abort(signal?.reason);
  const cleanup = () => signal?.removeEventListener('abort', cancel);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    if (abort.signal.aborted) {
      cleanup();
      return Response.json(errorPayload(new Error('AI_REQUEST_ABORTED')), { status: 499 });
    }
    const request = requestSchema.parse(body);
    const messages = coreMessages(request.messages);
    const tools: ToolSet = Object.create(null);
    for (const definition of request.tools ?? []) {
      const fn = definition.function;
      if (tools[fn.name]) return inputError();
      tools[fn.name] = {
        description: fn.description,
        parameters: jsonSchema<Record<string, unknown>>(
          fn.parameters as Parameters<typeof jsonSchema>[0],
        ),
      };
    }
    let toolChoice: ToolChoice<ToolSet> | undefined;
    if (request.tool_choice) {
      toolChoice =
        typeof request.tool_choice === 'string'
          ? request.tool_choice
          : { type: 'tool', toolName: request.tool_choice.function.name };
      if (typeof toolChoice === 'object' && !tools[toolChoice.toolName]) return inputError();
      if (!Object.keys(tools).length && toolChoice !== 'none' && toolChoice !== 'auto')
        return inputError();
    }
    const options = {
      model: createCloudModel(request.model, task, userId),
      messages,
      tools: Object.keys(tools).length ? tools : undefined,
      toolChoice,
      maxTokens: Math.min(
        request.max_output_tokens ??
          request.max_completion_tokens ??
          request.max_tokens ??
          AI_MAX_OUTPUT_TOKENS,
        AI_MAX_OUTPUT_TOKENS,
      ),
      maxRetries: 0,
      maxSteps: 1,
      abortSignal: abort.signal,
      stopSequences: typeof request.stop === 'string' ? [request.stop] : request.stop,
    };
    const id = `chatcmpl-${crypto.randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    if (!request.stream) {
      const result = await generateText(options);
      if (result.finishReason === 'error') throw new Error('AI_PROVIDER_ERROR');
      cleanup();
      return Response.json({
        id,
        object: 'chat.completion',
        created,
        model: request.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: result.text || null,
              ...(result.reasoning ? { reasoning: result.reasoning } : {}),
              ...(result.toolCalls.length
                ? {
                    tool_calls: result.toolCalls.map((call) => ({
                      id: call.toolCallId,
                      type: 'function',
                      function: { name: call.toolName, arguments: JSON.stringify(call.args) },
                    })),
                  }
                : {}),
            },
            finish_reason: finishReason(result.finishReason),
          },
        ],
        usage: usage(result.usage),
      });
    }
    const result = streamText({ ...options, toolCallStreaming: false });
    const iterator = result.fullStream[Symbol.asyncIterator]();
    const encoder = new TextEncoder();
    let toolIndex = 0;
    const envelope = (delta: Record<string, unknown>, reason: string | null = null) => ({
      id,
      object: 'chat.completion.chunk',
      created,
      model: request.model,
      choices: [{ index: 0, delta, finish_reason: reason }],
    });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const emit = (value: unknown) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
        try {
          while (true) {
            const next = await iterator.next();
            if (next.done) {
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
              cleanup();
              return;
            }
            const part = next.value;
            if (part.type === 'text-delta') {
              emit(envelope({ content: part.textDelta }));
              return;
            }
            if (part.type === 'reasoning') {
              emit(envelope({ reasoning: part.textDelta }));
              return;
            }
            if (part.type === 'tool-call') {
              emit(
                envelope({
                  tool_calls: [
                    {
                      index: toolIndex++,
                      id: part.toolCallId,
                      type: 'function',
                      function: { name: part.toolName, arguments: JSON.stringify(part.args) },
                    },
                  ],
                }),
              );
              return;
            }
            if (part.type === 'finish') {
              if (part.finishReason === 'error') throw new Error('AI_PROVIDER_ERROR');
              emit({ ...envelope({}, finishReason(part.finishReason)), usage: usage(part.usage) });
              return;
            }
            if (part.type === 'error') throw part.error;
          }
        } catch (error) {
          abort.abort();
          emit(errorPayload(error));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          cleanup();
        }
      },
      async cancel() {
        abort.abort();
        cleanup();
        await iterator.return?.();
      },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  } catch (error) {
    abort.abort();
    cleanup();
    return Response.json(errorPayload(error), {
      status:
        error instanceof CompatibilityError || error instanceof z.ZodError
          ? 400
          : signal?.aborted
            ? 499
            : 503,
    });
  }
}
