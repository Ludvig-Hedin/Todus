import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { callServerTool } from '@/lib/server-tool';
import { useSession } from '@/lib/auth-client';
import type { ReactNode } from 'react';
import { toast } from 'sonner';

export interface VoiceTranscriptEntry {
  role: 'user' | 'ai';
  text: string;
}

type VoiceContextInput = Record<string, unknown>;

interface VoiceContextType {
  status: string;
  isInitializing: boolean;
  isSpeaking: boolean;
  hasPermission: boolean;
  lastToolCall: string | null;
  isOpen: boolean;
  transcript: VoiceTranscriptEntry[];
  startConversation: (context?: VoiceContextInput) => Promise<void>;
  endConversation: () => Promise<void>;
  requestPermission: () => Promise<boolean>;
  sendContext: (context: VoiceContextInput) => void;
}

// The backend injects trusted schemas for these tools on the first session.update.
// Preserve the existing voice action surface while replacing the ElevenLabs transport.
const toolNames = new Set([
  'createTask', 'updateTask', 'completeTask', 'listTasks', 'createEvent', 'sendEmail',
  'composeEmail', 'markThreadsRead', 'markThreadsUnread', 'bulkArchive', 'bulkDelete',
  'createLabel', 'deleteLabel', 'modifyLabels', 'getUserLabels', 'getThread',
  'getThreadSummary', 'inboxRag', 'buildGmailSearchQuery', 'webSearch', 'getCurrentDate',
  'listMeetings', 'getMeetingSummary', 'searchMeetingTranscript',
]);

interface RealtimeFunctionCall {
  type: string;
  call_id?: string;
  name?: string;
  arguments?: string;
}

interface RealtimeEvent {
  type?: string;
  error?: string | { message?: string };
  message?: string;
  delta?: string;
  transcript?: string;
  item_id?: string;
  response?: {
    status?: string;
    status_details?: { error?: { message?: string } };
    output?: RealtimeFunctionCall[];
  };
}

interface VoiceConnection {
  id: number;
  socket: WebSocket | null;
  microphone: MediaStream | null;
  audio: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  capture: AudioWorkletNode | null;
  mutedOutput: GainNode | null;
  playing: Set<AudioBufferSourceNode>;
  nextPlaybackAt: number;
  outputItemId: string | null;
  outputStartedAt: number;
  outputDuration: number;
  ready: boolean;
  setupTimer: ReturnType<typeof setTimeout> | null;
  request: AbortController;
  handledCalls: Set<string>;
  instructions: string;
}

const captureProcessor = `
class TodusPCMInput extends AudioWorkletProcessor {
  constructor() { super(); this.samples = []; this.position = 0; this.output = []; }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    this.samples.push(...channel);
    const output = this.output;
    const step = sampleRate / 24000;
    while (this.position + 1 < this.samples.length) {
      const index = Math.floor(this.position);
      const fraction = this.position - index;
      const sample = this.samples[index] * (1 - fraction) + this.samples[index + 1] * fraction;
      output.push(Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767)));
      this.position += step;
    }
    const consumed = Math.floor(this.position);
    this.samples.splice(0, consumed);
    this.position -= consumed;
    while (output.length >= 2400) {
      const chunk = output.splice(0, 2400);
      const pcm = new ArrayBuffer(chunk.length * 2);
      const bytes = new DataView(pcm);
      chunk.forEach((sample, index) => bytes.setInt16(index * 2, sample, true));
      this.port.postMessage(pcm, [pcm]);
    }
    return true;
  }
}
registerProcessor('todus-pcm-input', TodusPCMInput);
`;

function encodePCM(pcm: ArrayBuffer): string {
  let value = '';
  const bytes = new Uint8Array(pcm);
  for (let index = 0; index < bytes.length; index++) value += String.fromCharCode(bytes[index]);
  return btoa(value);
}

function stopPlayback(connection: VoiceConnection) {
  for (const node of connection.playing) {
    try { node.stop(); } catch { /* Already drained. */ }
  }
  connection.playing.clear();
  connection.nextPlaybackAt = 0;
}

function dispose(connection: VoiceConnection) {
  connection.request.abort();
  if (connection.setupTimer) clearTimeout(connection.setupTimer);
  connection.setupTimer = null;
  connection.ready = false;
  connection.socket?.close(1000, 'Voice session ended');
  connection.socket = null;
  connection.microphone?.getTracks().forEach((track) => track.stop());
  connection.capture?.disconnect();
  connection.source?.disconnect();
  connection.mutedOutput?.disconnect();
  stopPlayback(connection);
  void connection.audio?.close().catch(() => undefined);
}

const VoiceContext = createContext<VoiceContextType | undefined>(undefined);

export function VoiceProvider({ children }: { children: ReactNode }) {
  const { data: session } = useSession();
  const [hasPermission, setHasPermission] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [status, setStatus] = useState('disconnected');
  const [lastToolCall, setLastToolCall] = useState<string | null>(null);
  const [isOpen, setOpen] = useState(false);
  const [transcript, setTranscript] = useState<VoiceTranscriptEntry[]>([]);
  const active = useRef<VoiceConnection | null>(null);
  const sequence = useRef(0);
  const currentContext = useRef<VoiceContextInput>({});

  const endConversation = useCallback(async () => {
    const connection = active.current;
    active.current = null;
    if (connection) dispose(connection);
    setStatus('disconnected');
    setOpen(false);
    setIsInitializing(false);
    setIsSpeaking(false);
    setLastToolCall(null);
  }, []);

  useEffect(() => () => {
    const connection = active.current;
    active.current = null;
    if (connection) dispose(connection);
  }, []);

  useEffect(() => {
    // Signing out must release the mic and paid socket, including during setup.
    if (!session?.user.id && active.current) void endConversation();
  }, [session?.user.id, endConversation]);

  const requestPermission = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setHasPermission(true);
      return true;
    } catch {
      toast.error('Microphone access denied. Please enable microphone permissions.');
      setHasPermission(false);
      return false;
    }
  };

  const startConversation = async (context?: VoiceContextInput) => {
    if (active.current || !session?.user.id) return;
    const connection: VoiceConnection = {
      id: ++sequence.current, socket: null, microphone: null, audio: null, source: null,
      capture: null, mutedOutput: null, playing: new Set(), nextPlaybackAt: 0,
      outputItemId: null, outputStartedAt: 0, outputDuration: 0, ready: false,
      setupTimer: null, request: new AbortController(), handledCalls: new Set(), instructions: '',
    };
    active.current = connection;
    currentContext.current = context ?? {};
    setIsInitializing(true);
    setStatus('connecting');
    setTranscript([]);
    const isCurrent = () => active.current === connection;
    const send = (message: Record<string, unknown>) => {
      if (!isCurrent() || connection.socket?.readyState !== WebSocket.OPEN) {
        throw new Error('Voice connection lost. Please reconnect.');
      }
      if (connection.socket.bufferedAmount > 256_000) {
        throw new Error('Voice connection is too slow. Please reconnect.');
      }
      connection.socket.send(JSON.stringify(message));
    };
    const fail = (message: string) => {
      if (!isCurrent()) return;
      toast.error(message);
      void endConversation();
    };
    try {
      // Resume audio in the original button gesture before awaiting permissions/network.
      connection.audio = new AudioContext();
      await connection.audio.resume();
      const microphone = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (!isCurrent()) { microphone.getTracks().forEach((track) => track.stop()); return; }
      connection.microphone = microphone;
      setHasPermission(true);
      const moduleURL = URL.createObjectURL(new Blob([captureProcessor], { type: 'text/javascript' }));
      try { await connection.audio.audioWorklet.addModule(moduleURL); }
      finally { URL.revokeObjectURL(moduleURL); }
      if (!isCurrent()) return;
      connection.capture = new AudioWorkletNode(connection.audio, 'todus-pcm-input');
      connection.source = connection.audio.createMediaStreamSource(microphone);
      connection.mutedOutput = connection.audio.createGain();
      connection.mutedOutput.gain.value = 0;
      connection.source.connect(connection.capture);
      connection.capture.connect(connection.mutedOutput);
      connection.mutedOutput.connect(connection.audio.destination);
      connection.capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (!isCurrent() || !connection.ready) return;
        try { send({ type: 'input_audio_buffer.append', audio: encodePCM(event.data) }); }
        catch (error) { fail(error instanceof Error ? error.message : 'Voice connection lost.'); }
      };
      const backend = new URL(import.meta.env.VITE_PUBLIC_BACKEND_URL || window.location.origin);
      const promptURL = new URL(`${backend.pathname.replace(/\/$/, '')}/api/ai/voice/system-prompt`, backend);
      const promptResponse = await fetch(promptURL, {
        credentials: 'include', signal: connection.request.signal,
      });
      if (!promptResponse.ok) throw new Error('Failed to prepare voice conversation. Please try again.');
      const prompt = await promptResponse.json() as { systemInstruction?: string };
      if (!isCurrent()) return;
      connection.instructions = prompt.systemInstruction ?? '';
      const socketURL = new URL(`${backend.pathname.replace(/\/$/, '')}/api/ai/voice-ws`, backend);
      socketURL.protocol = socketURL.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(socketURL);
      connection.socket = socket;
      connection.setupTimer = setTimeout(() => fail('Voice session did not start. Please try again.'), 15_000);
      socket.onopen = () => {
        if (!isCurrent()) return;
        send({
          type: 'session.update',
          session: {
            type: 'realtime', model: 'gpt-realtime-2.1-mini',
            instructions: `${connection.instructions}\nCurrent screen context: ${JSON.stringify(currentContext.current)}`,
            output_modalities: ['audio'], max_output_tokens: 1024,
            audio: {
              input: {
                format: { type: 'audio/pcm', rate: 24000 },
                transcription: { model: 'gpt-4o-mini-transcribe' },
                turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true, silence_duration_ms: 500 },
              },
              output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin' },
            },
          },
        });
      };
      socket.onmessage = async (event: MessageEvent<string>) => {
        if (!isCurrent()) return;
        try {
          const message = JSON.parse(event.data) as RealtimeEvent;
          if (typeof message.error === 'string' || message.type === 'error') {
            fail(typeof message.error === 'object' ? message.error.message ?? 'Voice service error.' : message.message ?? message.error ?? 'Voice service error.');
            return;
          }
          switch (message.type) {
            case 'session.updated':
              connection.ready = true;
              if (connection.setupTimer) clearTimeout(connection.setupTimer);
              connection.setupTimer = null;
              setStatus('connected'); setIsInitializing(false); setOpen(true);
              break;
            case 'response.created':
              connection.outputItemId = null; connection.outputStartedAt = 0; connection.outputDuration = 0;
              break;
            case 'response.output_audio.delta': {
              if (!message.delta || !connection.audio) break;
              const bytes = Uint8Array.from(atob(message.delta), (value) => value.charCodeAt(0));
              const data = new DataView(bytes.buffer);
              const buffer = connection.audio.createBuffer(1, Math.floor(bytes.length / 2), 24_000);
              const samples = buffer.getChannelData(0);
              for (let index = 0; index < samples.length; index++) samples[index] = data.getInt16(index * 2, true) / 32768;
              const node = connection.audio.createBufferSource();
              node.buffer = buffer; node.connect(connection.audio.destination);
              const start = Math.max(connection.audio.currentTime, connection.nextPlaybackAt);
              if (!connection.outputItemId) connection.outputStartedAt = start;
              connection.outputItemId = message.item_id ?? null;
              connection.outputDuration += buffer.duration;
              connection.nextPlaybackAt = start + buffer.duration;
              connection.playing.add(node); setIsSpeaking(true);
              node.onended = () => {
                connection.playing.delete(node); node.disconnect();
                if (isCurrent() && connection.playing.size === 0) setIsSpeaking(false);
              };
              node.start(start);
              break;
            }
            case 'input_audio_buffer.speech_started': {
              const itemId = connection.outputItemId;
              const played = connection.audio ? Math.max(0, Math.min(connection.outputDuration, connection.audio.currentTime - connection.outputStartedAt)) : 0;
              stopPlayback(connection); setIsSpeaking(false);
              connection.outputItemId = null;
              if (itemId) send({ type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.floor(played * 1000) });
              break;
            }
            case 'conversation.item.input_audio_transcription.completed':
              if (message.transcript) setTranscript((previous) => [...previous, { role: 'user', text: message.transcript! }].slice(-100));
              break;
            case 'response.output_audio_transcript.done':
              if (message.transcript) setTranscript((previous) => [...previous, { role: 'ai', text: message.transcript! }].slice(-100));
              break;
            case 'response.done': {
              if (message.response?.status === 'failed') throw new Error(message.response.status_details?.error?.message ?? 'Voice response failed.');
              const calls = (message.response?.output ?? []).filter((item) => item.type === 'function_call' && item.call_id && !connection.handledCalls.has(item.call_id));
              for (const call of calls) {
                const id = call.call_id!;
                connection.handledCalls.add(id);
                const name = call.name ?? '';
                setLastToolCall(`Running ${name}…`);
                let output: unknown;
                try {
                  if (!toolNames.has(name)) throw new Error('Unknown voice tool.');
                  const params: unknown = JSON.parse(call.arguments ?? '{}');
                  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid voice tool arguments.');
                  output = await callServerTool(name, params, session.user.email ?? '');
                } catch (error) {
                  output = { success: false, error: error instanceof Error ? error.message : 'Voice action failed.' };
                }
                if (!isCurrent()) return;
                send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: typeof output === 'string' ? output : JSON.stringify(output ?? { success: true }) } });
              }
              if (isCurrent()) {
                setLastToolCall(null);
                if (calls.length) send({ type: 'response.create' });
              }
              break;
            }
          }
        } catch (error) { fail(error instanceof Error ? error.message : 'Voice service error.'); }
      };
      socket.onerror = () => fail('Voice connection failed. Please try again.');
      socket.onclose = () => {
        if (isCurrent()) {
          toast.error('Voice session ended. Start a new conversation to continue.');
          void endConversation();
        }
      };
    } catch (error) {
      if (!isCurrent()) return;
      fail(error instanceof Error ? error.message : 'Failed to start conversation. Please try again.');
    }
  };

  const sendContext = (context: VoiceContextInput) => {
    currentContext.current = context;
    const connection = active.current;
    if (!connection?.ready || connection.socket?.readyState !== WebSocket.OPEN) return;
    connection.socket.send(JSON.stringify({
      type: 'session.update',
      session: { instructions: `${connection.instructions}\nCurrent screen context: ${JSON.stringify(context)}` },
    }));
  };

  return (
    <VoiceContext.Provider value={{ status, isInitializing, isSpeaking, hasPermission, lastToolCall, isOpen, transcript, startConversation, endConversation, requestPermission, sendContext }}>
      {children}
    </VoiceContext.Provider>
  );
}

export function useVoice() {
  const context = useContext(VoiceContext);
  if (!context) throw new Error('useVoice must be used within a VoiceProvider');
  return context;
}

export { VoiceContext };
