import { getActiveConnection, getZeroDB } from './server-utils';
import { tools as buildTools } from '../routes/agent/tools';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { reserveAiSpend } from './ai-spend';
import type { HonoContext } from '../ctx';
import type { ZodTypeAny } from 'zod';
import type { Context } from 'hono';
import { env } from '../env';

class VoicePolicyError extends Error {}

type ObjectValue = Record<string, unknown>;
type VoiceTool = { type: 'function'; name: string; description: string; parameters: ObjectValue };
type AudioRange = { start: number; end: number };
type TranscriptionJob = AudioRange & { itemId: string };
type SpendTicket = {
  reservation: Awaited<ReturnType<typeof reserveAiSpend>>;
  maximum: number;
  paid: boolean;
  settled: boolean;
};

export const VOICE_LIMITS = {
  model: 'gpt-realtime-2.1-mini',
  maximumUsd: 5,
  wallMs: 5 * 60_000,
  handshakeMs: 10_000,
  setupMs: 15_000,
  inputAudioBytes: 120 * 24_000 * 2,
  configurationBytes: 32_000,
  textBytes: 20_000,
  frameBytes: 65_536,
  earlyFrames: 16,
  earlyBytes: 256_000,
  responses: 20,
  toolCalls: 20,
  inputTurns: 20,
  transcriptions: 20,
  transcriptionMs: 45_000,
  outputTokens: 512,
  conversationTokens: 16_000,
} as const;

const WEB_TOOL_NAMES = [
  'createTask',
  'updateTask',
  'completeTask',
  'listTasks',
  'createEvent',
  'sendEmail',
  'composeEmail',
  'markThreadsRead',
  'markThreadsUnread',
  'bulkArchive',
  'bulkDelete',
  'createLabel',
  'deleteLabel',
  'modifyLabels',
  'getUserLabels',
  'getThread',
  'getThreadSummary',
  'inboxRag',
  'buildGmailSearchQuery',
  'webSearch',
  'getCurrentDate',
  'listMeetings',
  'getMeetingSummary',
  'searchMeetingTranscript',
] as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const byteLength = (value: string) => encoder.encode(value).length;
const object = (value: unknown): ObjectValue => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new VoicePolicyError('Invalid voice event.');
  }
  return value as ObjectValue;
};
const text = (value: unknown, maximum: number): string => {
  if (typeof value !== 'string' || byteLength(value) > maximum) {
    throw new VoicePolicyError('Voice message exceeds the allowed size.');
  }
  return value;
};
const count = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new VoicePolicyError('Invalid voice token usage.');
  }
  return value as number;
};

/** Noncached rates provide a conservative ceiling when cache discounts are not known. */
export function realtimeUsageUsd(value: unknown): number {
  const usage = object(value);
  const input = object(usage.input_token_details);
  const output = object(usage.output_token_details);
  const inputAudio = count(input.audio_tokens ?? 0);
  const inputText = count(input.text_tokens ?? 0);
  const outputAudio = count(output.audio_tokens ?? 0);
  const outputText = count(output.text_tokens ?? 0);
  if (
    count(input.image_tokens ?? 0) !== 0 ||
    inputAudio + inputText !== count(usage.input_tokens) ||
    outputAudio + outputText !== count(usage.output_tokens) ||
    outputAudio + outputText > VOICE_LIMITS.outputTokens
  ) {
    throw new VoicePolicyError('Unexpected voice token usage.');
  }
  return (inputAudio * 10 + inputText * 0.6 + outputAudio * 20 + outputText * 2.4) / 1_000_000;
}

function transcriptionUsageUsd(value: unknown): number {
  const usage = object(value);
  if (usage.type !== 'tokens') throw new VoicePolicyError('Missing transcription token usage.');
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  if (input > 16_000 || output > 2_000)
    throw new VoicePolicyError('Unexpected transcription token usage.');
  return (input * 1.25 + output * 5) / 1_000_000;
}

/** PCM samples, not client metadata, determine the uploaded WAV duration. */
function pcmWave(audio: Uint8Array, range: AudioRange): Uint8Array<ArrayBuffer> {
  const size = range.end - range.start;
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    size <= 0 ||
    range.end > audio.length ||
    size > VOICE_LIMITS.inputAudioBytes ||
    range.start % 2 ||
    range.end % 2
  ) {
    throw new VoicePolicyError('Invalid voice transcription sample range.');
  }
  const wav = new Uint8Array(44 + size);
  const header = new DataView(wav.buffer);
  const tag = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++)
      wav[offset + index] = value.charCodeAt(index);
  };
  tag(0, 'RIFF');
  header.setUint32(4, 36 + size, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 24_000, true);
  header.setUint32(28, 48_000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  tag(36, 'data');
  header.setUint32(40, size, true);
  wav.set(audio.subarray(range.start, range.end), 44);
  return wav;
}

function trustedOrigin(value: string): boolean {
  const configured = [
    env.VITE_PUBLIC_APP_URL,
    env.VITE_PUBLIC_BACKEND_URL,
    env.BASE_URL,
    env.BETTER_AUTH_URL,
    ...(env.BETTER_AUTH_TRUSTED_ORIGINS ?? '').split(','),
  ];
  const allowed = new Set<string>();
  for (const entry of configured) {
    if (!entry || entry.includes('*')) continue;
    try {
      const url = new URL(entry.trim());
      if (
        (url.protocol === 'https:' || url.protocol === 'http:') &&
        !url.username &&
        !url.password
      ) {
        allowed.add(url.origin);
      }
    } catch {
      /* Invalid configuration never widens accepted origins. */
    }
  }
  return allowed.has(value);
}

function validateTools(value: unknown): VoiceTool[] {
  if (!Array.isArray(value) || value.length > 32)
    throw new VoicePolicyError('Invalid voice tool declarations.');
  const names = new Set<string>();
  return value.map((entry) => {
    const tool = object(entry);
    const name = text(tool.name, 64);
    if (tool.type !== 'function' || !/^[A-Za-z0-9_]+$/.test(name) || names.has(name)) {
      throw new VoicePolicyError('Only unique function tools are allowed in voice sessions.');
    }
    names.add(name);
    const parameters = object(tool.parameters);
    if (parameters.type !== 'object')
      throw new VoicePolicyError('Voice tool parameters must be an object schema.');
    return { type: 'function', name, description: text(tool.description ?? '', 4_000), parameters };
  });
}

async function webTools(userId: string): Promise<VoiceTool[]> {
  // getActiveConnection resolves against the authenticated Hono user. Check
  // ownership again before deriving schemas for anything that can mutate mail.
  const connection = await getActiveConnection();
  if (!connection || connection.userId !== userId) {
    throw new VoicePolicyError('Connect a mail account before using voice actions.');
  }
  const db = await getZeroDB(userId);
  const settings = await db.findUserSettings();
  const taskWritesAllowed = settings?.settings?.aiCanWriteTasks ?? true;
  const calendarWritesAllowed = settings?.settings?.aiCanWriteCalendar ?? true;
  const available: Record<string, { description?: string; parameters?: unknown }> =
    await buildTools(connection.id);
  const declarations: VoiceTool[] = [];
  for (const name of WEB_TOOL_NAMES) {
    if (!taskWritesAllowed && ['createTask', 'updateTask', 'completeTask'].includes(name)) continue;
    if (!calendarWritesAllowed && name === 'createEvent') continue;
    const tool = available[name];
    if (!tool?.parameters)
      throw new VoicePolicyError(`Voice action ${name} is temporarily unavailable.`);
    const parameters = zodToJsonSchema(tool.parameters as ZodTypeAny, {
      $refStrategy: 'none',
      target: 'jsonSchema7',
    });
    const schema = object(parameters);
    delete schema.$schema;
    declarations.push({
      type: 'function',
      name,
      description: tool.description ?? '',
      parameters: schema,
    });
  }
  return validateTools(declarations);
}

/** All paid realtime traffic stays on this authenticated, pre-reserved relay. */
export async function relayVoice(c: Context<HonoContext>): Promise<Response> {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.text('Expected WebSocket upgrade', 426);
  }
  const [client, downstream] = Object.values(new WebSocketPair());
  downstream.accept();
  const response = new Response(null, { status: 101, webSocket: client } as ResponseInit & {
    webSocket: WebSocket;
  });
  const closeSocket = (socket: WebSocket | null, code: number, reason: string) => {
    try {
      socket?.close(code, reason);
    } catch {
      /* Already closed. */
    }
  };
  const reject = (code: number, tag: string, message: string) => {
    try {
      downstream.send(JSON.stringify({ error: tag, message }));
    } catch {
      /* Client has left. */
    }
    closeSocket(downstream, code, tag);
    return response;
  };
  const user = c.var.sessionUser;
  if (!user) return reject(4401, 'unauthenticated', 'Sign in to use voice chat.');
  const origin = c.req.header('Origin');
  if (origin && !trustedOrigin(origin)) {
    return reject(4403, 'untrusted_origin', 'Voice connection rejected for this origin.');
  }
  if (!env.OPENAI_API_KEY)
    return reject(4503, 'voice_not_configured', 'Voice chat is not configured.');

  let upstream: WebSocket | null = null;
  let closed = false;
  let admitted = false;
  let draining = false;
  let setupDone = false;
  let manualTurns = false;
  let tools: VoiceTool[] | undefined;
  let instructions = '';
  let audioBytes = 0;
  let textBytes = 0;
  let queueBytes = 0;
  let requestedResponses = 0;
  let createdResponses = 0;
  let committedTurns = 0;
  let inputCommitted = false;
  let uncommittedAudioBytes = 0;
  let manualCommits = 0;
  let heldMaximumUsd = 0;
  let settlementTail = Promise.resolve();
  let unassignedResponseSpend: SpendTicket | undefined;
  const spendTickets = new Set<SpendTicket>();
  const responseSpend = new Map<string, SpendTicket>();
  let pcmAudio: Uint8Array | undefined;
  let manualAudioStart = 0;
  let transcriptionAdmissions = 0;
  let transcribing = false;
  const transcriptionJobs: TranscriptionJob[] = [];
  const manualAudioRanges: AudioRange[] = [];
  const speechRanges = new Map<string, { start: number; end?: number }>();
  const admittedTranscriptions = new Set<string>();
  let costUsd = 0;
  let activeResponse = false;
  let autoResponsePending = false;
  let functionCalls = 0;
  let reservation: Promise<Awaited<ReturnType<typeof reserveAiSpend>>>;
  let wallTimer: ReturnType<typeof setTimeout> | undefined;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  const queue: { message: ObjectValue; bytes: number }[] = [];
  const createdIDs = new Set<string>();
  const doneIDs = new Set<string>();
  const committedIDs = new Set<string>();
  const pendingCalls = new Set<string>();
  const allCalls = new Set<string>();
  const audioItems = new Set<string>();

  const keepAlive = (work: Promise<unknown>) => {
    const observed = work.catch(() => {
      console.error('[voice-ws] background operation failed');
    });
    try {
      c.executionCtx.waitUntil(observed);
    } catch {
      void observed;
    }
  };
  const settleTicket = (ticket: SpendTicket, actual?: number) => {
    if (ticket.settled) return;
    ticket.settled = true;
    spendTickets.delete(ticket);
    heldMaximumUsd = Math.max(0, heldMaximumUsd - ticket.maximum);
    const cost = !ticket.paid ? 0 : actual === undefined ? ticket.maximum : actual;
    costUsd += cost;
    // Admission waits for prior settlement so a finished response does not
    // temporarily occupy an extra concurrency slot during the next turn.
    // A failed settlement must not prevent other admitted calls from getting
    // their own settlement attempt during shutdown.
    settlementTail = settlementTail
      .catch(() => undefined)
      .then(() => ticket.reservation.settle(cost));
    keepAlive(settlementTail);
  };
  const admitSpend = async (maximum: number, kind: string): Promise<SpendTicket | undefined> => {
    if (closed) return;
    if (costUsd + heldMaximumUsd + maximum > VOICE_LIMITS.maximumUsd) {
      throw new VoicePolicyError('Voice session reached its credit limit.');
    }
    // Claim the session ceiling synchronously, before either async admission
    // can race another response or transcription into the same headroom.
    heldMaximumUsd += maximum;
    try {
      await settlementTail;
      if (closed) {
        heldMaximumUsd -= maximum;
        return;
      }
      const reservation = await reserveAiSpend({ userId: user.id, kind, maxCostUsd: maximum });
      const ticket = { reservation, maximum, paid: false, settled: false };
      spendTickets.add(ticket);
      if (closed) {
        settleTicket(ticket, 0);
        return;
      }
      return ticket;
    } catch {
      heldMaximumUsd = Math.max(0, heldMaximumUsd - maximum);
      throw new VoicePolicyError('AI credits or the app spending limit are unavailable.');
    }
  };
  const finish = (code: number, tag: string, message?: string) => {
    if (closed) return;
    closed = true;
    if (message) {
      try {
        downstream.send(JSON.stringify({ error: tag, message }));
      } catch {
        /* Client closed. */
      }
    }
    abort.abort();
    clearTimeout(wallTimer);
    clearTimeout(handshakeTimer);
    clearTimeout(setupTimer);
    queue.length = 0;
    queueBytes = 0;
    transcriptionJobs.length = 0;
    pcmAudio = undefined;
    closeSocket(upstream, 1000, 'Voice session ended');
    closeSocket(downstream, code, tag);
    // Every paid request owns its own idempotent reservation. Unknown usage
    // settles that call's maximum, rather than charging an unused whole session.
    for (const ticket of spendTickets) settleTicket(ticket);
    keepAlive(reservation.then((value) => value.settle(0)));
  };
  const forward = (message: ObjectValue) => {
    if (closed || !upstream) throw new VoicePolicyError('Voice connection is closed.');
    upstream.send(JSON.stringify(message));
  };
  const requestResponse = async () => {
    if (requestedResponses >= VOICE_LIMITS.responses) {
      finish(
        4402,
        'voice_response_limit',
        'Voice session reached its response limit. Start a new conversation to continue.',
      );
      return;
    }
    if (activeResponse) throw new VoicePolicyError('A voice response is already in progress.');
    requestedResponses += 1;
    activeResponse = true;
    try {
      // Configuration can change while async admission is in flight. Hold
      // its fixed ceiling, not a snapshot of today's smaller instructions.
      const maximum =
        (VOICE_LIMITS.conversationTokens * 10 +
          VOICE_LIMITS.configurationBytes * 0.6 +
          VOICE_LIMITS.outputTokens * 20) /
        1_000_000;
      const ticket = await admitSpend(maximum, 'voice-response');
      if (!ticket || closed) return;
      unassignedResponseSpend = ticket;
      ticket.paid = true;
      forward({ type: 'response.create' });
    } catch (error) {
      activeResponse = false;
      finish(
        4402,
        'ai_budget_denied',
        error instanceof VoicePolicyError ? error.message : 'Voice spending admission failed.',
      );
    }
  };
  const addText = (value: string) => {
    textBytes += byteLength(value);
    if (textBytes > VOICE_LIMITS.textBytes)
      throw new VoicePolicyError('Voice session reached its text context limit.');
  };

  const drainTranscriptions = async () => {
    if (transcribing || closed) return;
    transcribing = true;
    try {
      while (transcriptionJobs.length && !closed) {
        const job = transcriptionJobs.shift()!;
        const requestAbort = new AbortController();
        const cancel = () => requestAbort.abort();
        abort.signal.addEventListener('abort', cancel, { once: true });
        const timer = setTimeout(cancel, VOICE_LIMITS.transcriptionMs);
        let ticket: SpendTicket | undefined;
        try {
          if (!pcmAudio || closed) return;
          const wav = pcmWave(pcmAudio.subarray(0, audioBytes), job);
          const body = new FormData();
          body.append('model', 'gpt-4o-mini-transcribe-2025-12-15');
          body.append('file', new Blob([wav], { type: 'audio/wav' }), 'voice-turn.wav');
          // Admission count was claimed before enqueue; the shared user/app
          // budget is also reserved before this individual provider request.
          ticket = await admitSpend(0.03, 'voice-transcription');
          if (!ticket || closed) return;
          ticket.paid = true;
          const result = await fetch('https://api.openai.com/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
            body,
            signal: requestAbort.signal,
          });
          if (!result.ok) throw new VoicePolicyError('Voice transcription failed.');
          const transcript = object(await result.json());
          if (closed) return;
          const value = text(transcript.text, 32_000);
          let actual: number | undefined;
          try {
            actual = transcriptionUsageUsd(transcript.usage);
          } catch {
            /* Settle the pinned maximum. */
          }
          settleTicket(ticket, actual);
          downstream.send(
            JSON.stringify({
              type: 'conversation.item.input_audio_transcription.completed',
              item_id: job.itemId,
              content_index: 0,
              transcript: value,
              usage: transcript.usage,
            }),
          );
        } catch {
          if (closed) return;
          if (ticket) settleTicket(ticket);
          downstream.send(
            JSON.stringify({
              type: 'conversation.item.input_audio_transcription.failed',
              item_id: job.itemId,
              content_index: 0,
              error: { message: 'Could not transcribe this speaking turn.' },
            }),
          );
        } finally {
          clearTimeout(timer);
          abort.signal.removeEventListener('abort', cancel);
        }
      }
    } finally {
      transcribing = false;
    }
  };
  const admitTranscription = (itemId: string) => {
    if (admittedTranscriptions.has(itemId)) return;
    if (transcriptionAdmissions >= VOICE_LIMITS.transcriptions) {
      throw new VoicePolicyError('Voice session reached its transcription limit.');
    }
    // This counter gates the paid HTTP call, independently of provider VAD
    // delivery timing. Even a hostile burst can admit at most20 total jobs.
    transcriptionAdmissions += 1;
    admittedTranscriptions.add(itemId);
    const range = manualTurns ? manualAudioRanges.shift() : speechRanges.get(itemId);
    speechRanges.delete(itemId);
    if (
      !range ||
      range.end === undefined ||
      range.start < 0 ||
      range.end > audioBytes ||
      range.end <= range.start ||
      range.start % 2 ||
      range.end % 2
    ) {
      throw new VoicePolicyError('Voice provider returned an invalid speaking turn range.');
    }
    transcriptionJobs.push({ itemId, start: range.start, end: range.end });
    keepAlive(drainTranscriptions());
  };

  const onUpstream = (event: MessageEvent) => {
    if (closed) return;
    try {
      const raw =
        typeof event.data === 'string' ? event.data : decoder.decode(event.data as ArrayBuffer);
      if (byteLength(raw) > 1_048_576)
        throw new VoicePolicyError('Voice provider response is too large.');
      const message = object(JSON.parse(raw));
      const type = message.type;
      if (type === 'error') {
        finish(
          4502,
          'voice_provider_error',
          'Voice provider rejected the session. Please reconnect.',
        );
        return;
      }
      if (type === 'response.created') {
        const modelResponse = object(message.response);
        const id = text(modelResponse.id, 128);
        if (createdIDs.has(id)) return;
        if (!createdIDs.has(id)) {
          const ticket = unassignedResponseSpend;
          if (!ticket) throw new VoicePolicyError('Voice response has no spending reservation.');
          responseSpend.set(id, ticket);
          unassignedResponseSpend = undefined;
          createdIDs.add(id);
          createdResponses += 1;
          if (createdResponses > VOICE_LIMITS.responses || createdResponses > requestedResponses) {
            finish(4402, 'voice_response_limit', 'Voice session reached its response limit.');
            return;
          }
        }
      } else if (type === 'input_audio_buffer.speech_started') {
        const id = text(message.item_id, 128);
        const start = count(message.audio_start_ms) * 48;
        if (start > audioBytes) throw new VoicePolicyError('Invalid voice speech start.');
        speechRanges.set(id, { start });
      } else if (type === 'input_audio_buffer.speech_stopped') {
        const id = text(message.item_id, 128);
        const range = speechRanges.get(id);
        const end = count(message.audio_end_ms) * 48;
        if (!range || end < range.start || end > audioBytes)
          throw new VoicePolicyError('Invalid voice speech end.');
        range.end = end;
      } else if (type === 'input_audio_buffer.committed') {
        const id = text(message.item_id, 128);
        if (!committedIDs.has(id)) {
          committedIDs.add(id);
          committedTurns += 1;
          if (committedTurns > VOICE_LIMITS.inputTurns) {
            finish(4402, 'voice_input_limit', 'Voice session reached its speaking turn limit.');
            return;
          }
          admitTranscription(id);
          inputCommitted = true;
          uncommittedAudioBytes = 0;
          if (!manualTurns) {
            if (activeResponse) autoResponsePending = true;
            else keepAlive(requestResponse());
          }
        }
      } else if (
        type === 'conversation.item.input_audio_transcription.completed' ||
        type === 'conversation.item.input_audio_transcription.failed'
      ) {
        // Automatic transcription is forcibly disabled upstream. Only our
        // explicitly admitted HTTP jobs may generate transcript events.
        throw new VoicePolicyError('Unexpected automatic provider transcription.');
      } else if (type === 'response.output_audio.delta') {
        audioItems.add(text(message.item_id, 128));
      } else if (type === 'response.done') {
        const modelResponse = object(message.response);
        const id = text(modelResponse.id, 128);
        if (doneIDs.has(id)) return;
        if (!doneIDs.has(id)) {
          doneIDs.add(id);
          const ticket = responseSpend.get(id);
          if (!ticket) throw new VoicePolicyError('Voice response has no spending reservation.');
          let actual: number | undefined;
          try {
            actual = realtimeUsageUsd(modelResponse.usage);
          } catch {
            /* Settle this response's maximum. */
          }
          settleTicket(ticket, actual);
          responseSpend.delete(id);
          const output = modelResponse.output;
          if (!Array.isArray(output)) throw new VoicePolicyError('Invalid voice response output.');
          for (const entry of output) {
            const item = object(entry);
            if (item.type !== 'function_call') continue;
            const callId = text(item.call_id, 128);
            const name = text(item.name, 64);
            if (!tools?.some((tool) => tool.name === name))
              throw new VoicePolicyError('Voice provider requested an unknown action.');
            if (!allCalls.has(callId)) {
              allCalls.add(callId);
              functionCalls += 1;
              if (functionCalls > VOICE_LIMITS.toolCalls)
                throw new VoicePolicyError('Voice session reached its action limit.');
              pendingCalls.add(callId);
            }
          }
          activeResponse = false;
        }
      }
      if (costUsd > VOICE_LIMITS.maximumUsd) {
        finish(4402, 'voice_cost_limit', 'Voice session reached its credit limit.');
        return;
      }
      if (!closed) downstream.send(raw);
      if (type === 'response.done' && autoResponsePending && pendingCalls.size === 0 && !closed) {
        autoResponsePending = false;
        keepAlive(requestResponse());
      }
    } catch {
      finish(
        4502,
        'voice_provider_error',
        'Voice provider returned an invalid response. Please reconnect.',
      );
    }
  };

  const connectUpstream = async () => {
    handshakeTimer = setTimeout(
      () => finish(4502, 'voice_upstream_timeout', 'Voice provider did not connect in time.'),
      VOICE_LIMITS.handshakeMs,
    );
    const result = await fetch(`https://api.openai.com/v1/realtime?model=${VOICE_LIMITS.model}`, {
      headers: { Upgrade: 'websocket', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      signal: abort.signal,
    });
    const socket = result.webSocket;
    if (!socket) throw new VoicePolicyError('Voice provider rejected the connection.');
    socket.accept();
    if (closed) {
      closeSocket(socket, 1000, 'Client disconnected');
      return;
    }
    clearTimeout(handshakeTimer);
    handshakeTimer = undefined;
    upstream = socket;
    socket.addEventListener('message', onUpstream);
    socket.addEventListener('close', () => finish(1000, 'voice_provider_closed'));
    socket.addEventListener('error', () =>
      finish(4502, 'voice_provider_error', 'Voice provider connection failed.'),
    );
  };

  const process = async (message: ObjectValue) => {
    if (closed) return;
    const type = text(message.type, 64);
    if (type === 'session.update') {
      const config = object(message.session);
      if (config.instructions !== undefined)
        instructions = text(config.instructions, VOICE_LIMITS.configurationBytes);
      if (config.tools !== undefined) tools = validateTools(config.tools);
      else tools ??= await webTools(user.id);
      if (closed) return;
      if (byteLength(JSON.stringify({ instructions, tools })) > VOICE_LIMITS.configurationBytes) {
        throw new VoicePolicyError('Voice instructions and tools exceed the allowed size.');
      }
      if (!setupDone) {
        const audio = config.audio === undefined ? {} : object(config.audio);
        const input = audio.input === undefined ? {} : object(audio.input);
        manualTurns = input.turn_detection === null;
        await connectUpstream();
        if (closed) return;
        setupDone = true;
        clearTimeout(setupTimer);
        setupTimer = undefined;
      }
      forward({
        type,
        session: {
          type: 'realtime',
          model: VOICE_LIMITS.model,
          instructions,
          tools,
          tool_choice: 'auto',
          output_modalities: ['audio'],
          max_output_tokens: VOICE_LIMITS.outputTokens,
          // Every response is admitted locally. Continuous VAD retains its UX,
          // but cannot autonomously create an uncounted paid model response.
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: 24_000 },
              transcription: null,
              turn_detection: manualTurns
                ? null
                : {
                    type: 'server_vad',
                    create_response: false,
                    interrupt_response: true,
                    silence_duration_ms: 500,
                  },
            },
            output: { format: { type: 'audio/pcm', rate: 24_000 }, voice: 'marin' },
          },
          // At most 20 × (16k conversation tokens at the highest input rate,
          // 32k instruction bytes at text rates, 512 output tokens) plus bounded
          // transcription stays below the $5 reservation even without caching.
          truncation: {
            type: 'retention_ratio',
            retention_ratio: 0.8,
            token_limits: { post_instructions: VOICE_LIMITS.conversationTokens },
          },
        },
      });
      return;
    }
    if (!setupDone) throw new VoicePolicyError('Configure the voice session before sending input.');
    if (type === 'input_audio_buffer.append') {
      const audio = text(message.audio, VOICE_LIMITS.frameBytes);
      if (!audio.length || audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(audio))
        throw new VoicePolicyError('Invalid voice audio encoding.');
      const decoded = atob(audio);
      if (!decoded.length || decoded.length % 2 !== 0)
        throw new VoicePolicyError('Voice audio must be PCM16 mono.');
      const nextAudioBytes = audioBytes + decoded.length;
      if (
        nextAudioBytes > VOICE_LIMITS.inputAudioBytes ||
        committedTurns >= VOICE_LIMITS.inputTurns ||
        requestedResponses >= VOICE_LIMITS.responses
      ) {
        throw new VoicePolicyError('Voice session reached its audio or turn limit.');
      }
      pcmAudio ??= new Uint8Array(VOICE_LIMITS.inputAudioBytes);
      for (let index = 0; index < decoded.length; index++)
        pcmAudio[audioBytes + index] = decoded.charCodeAt(index);
      audioBytes = nextAudioBytes;
      uncommittedAudioBytes += decoded.length;
      inputCommitted = false;
      forward({ type, audio });
    } else if (type === 'input_audio_buffer.commit') {
      if (
        !manualTurns ||
        inputCommitted ||
        uncommittedAudioBytes < 4_800 ||
        manualCommits >= VOICE_LIMITS.inputTurns
      )
        throw new VoicePolicyError('Invalid voice audio commit.');
      inputCommitted = true;
      uncommittedAudioBytes = 0;
      manualCommits += 1;
      manualAudioRanges.push({ start: manualAudioStart, end: audioBytes });
      manualAudioStart = audioBytes;
      forward({ type });
    } else if (type === 'input_audio_buffer.clear' || type === 'response.cancel') {
      if (type === 'input_audio_buffer.clear') {
        inputCommitted = false;
        uncommittedAudioBytes = 0;
        manualAudioStart = audioBytes;
      }
      forward({ type });
    } else if (type === 'response.create') {
      if (pendingCalls.size) throw new VoicePolicyError('Voice action results are still pending.');
      autoResponsePending = false;
      await requestResponse();
    } else if (type === 'conversation.item.create') {
      const item = object(message.item);
      if (item.type === 'function_call_output') {
        const callId = text(item.call_id, 128);
        if (!pendingCalls.has(callId))
          throw new VoicePolicyError('Unknown or duplicate voice action result.');
        const output = text(item.output, VOICE_LIMITS.textBytes);
        addText(output);
        pendingCalls.delete(callId);
        forward({ type, item: { type: 'function_call_output', call_id: callId, output } });
      } else if (
        item.type === 'message' &&
        item.role === 'user' &&
        Array.isArray(item.content) &&
        item.content.length > 0 &&
        item.content.length <= 8
      ) {
        const content = item.content.map((part: unknown) => {
          const value = object(part);
          if (value.type !== 'input_text')
            throw new VoicePolicyError(
              'Voice images and inline audio are not supported by this metered session.',
            );
          const input = text(value.text, VOICE_LIMITS.textBytes);
          addText(input);
          return { type: 'input_text', text: input };
        });
        forward({ type, item: { type: 'message', role: 'user', content } });
      } else throw new VoicePolicyError('Unsupported voice conversation item.');
    } else if (type === 'conversation.item.truncate') {
      const itemId = text(message.item_id, 128);
      const end = count(message.audio_end_ms);
      if (!audioItems.has(itemId) || message.content_index !== 0 || end > VOICE_LIMITS.wallMs)
        throw new VoicePolicyError('Invalid voice playback truncation.');
      forward({ type, item_id: itemId, content_index: 0, audio_end_ms: end });
    } else throw new VoicePolicyError('Unsupported voice event.');
  };

  const drain = async () => {
    if (!admitted || draining || closed) return;
    draining = true;
    try {
      while (queue.length && !closed) {
        const entry = queue.shift()!;
        queueBytes -= entry.bytes;
        await process(entry.message);
      }
    } catch (error) {
      finish(
        4402,
        'voice_session_rejected',
        error instanceof VoicePolicyError
          ? error.message
          : 'Voice setup or connection failed. Please try again.',
      );
    } finally {
      draining = false;
    }
  };
  downstream.addEventListener('message', (event) => {
    if (closed) return;
    try {
      if (typeof event.data !== 'string')
        throw new VoicePolicyError('Voice events must be JSON text.');
      const bytes = byteLength(event.data);
      if (
        bytes > VOICE_LIMITS.frameBytes ||
        queue.length >= VOICE_LIMITS.earlyFrames ||
        queueBytes + bytes > VOICE_LIMITS.earlyBytes
      ) {
        throw new VoicePolicyError('Voice connection exceeded its input buffer limit.');
      }
      const message = object(JSON.parse(event.data));
      queue.push({ message, bytes });
      queueBytes += bytes;
      keepAlive(drain());
    } catch (error) {
      finish(
        4402,
        'voice_input_rejected',
        error instanceof VoicePolicyError ? error.message : 'Invalid voice input.',
      );
    }
  });
  downstream.addEventListener('close', () => finish(1000, 'voice_client_closed'));
  downstream.addEventListener('error', () => finish(1011, 'voice_client_error'));
  reservation = reserveAiSpend({ userId: user.id, kind: 'voice-preflight', maxCostUsd: 0.001 });
  keepAlive(
    reservation
      .then(async (preflight) => {
        await preflight.settle(0);
        if (closed) return;
        admitted = true;
        wallTimer = setTimeout(
          () => finish(4402, 'voice_time_limit', 'Voice session reached its five minute limit.'),
          VOICE_LIMITS.wallMs,
        );
        setupTimer = setTimeout(
          () =>
            finish(
              4402,
              'voice_setup_timeout',
              'Voice session did not receive a configuration in time.',
            ),
          VOICE_LIMITS.setupMs,
        );
        return drain();
      })
      .catch(() => {
        finish(4402, 'ai_budget_denied', 'AI credits or the app spending limit are unavailable.');
      }),
  );
  return response;
}
