/**
 * Centralized AI model resolution.
 *
 * Converts a (provider, modelId) pair from user settings into a Vercel AI SDK
 * LanguageModel instance. This replaces the scattered model selection logic that
 * was previously hardcoded across 10+ files.
 *
 * Key design decisions:
 * - Ollama uses the OpenAI-compatible endpoint (/v1/) so we reuse @ai-sdk/openai
 *   with a custom baseURL — no new dependency needed.
 * - When provider is 'ollama' and it's unreachable, we throw (no silent fallback).
 * - Cloud requests use the common approved catalog and the prepaid spend guard.
 */

import { DEFAULT_AI_MODEL, normalizeAITextModel } from '@zero/shared';
import { createCloudModel } from './ai-model-policy';
import { createOpenAI } from '@ai-sdk/openai';
import type { UserSettings } from './schemas';
import type { LanguageModel } from 'ai';
import type { ZeroEnv } from '../env';

// Re-export the provider enum values for consumers
export const AI_PROVIDERS = [
  'auto',
  'openai',
  'anthropic',
  'google',
  'groq',
  'openrouter',
  'ollama',
] as const;
export type AIProvider = (typeof AI_PROVIDERS)[number];

/**
 * Providers that run inference on the user's own hardware, never on a paid
 * upstream API. Requests routed to these providers must be exempt from
 * `hasAiCredits` pre-flight and from `trackAiUsage` post-stream metering —
 * billing them would charge users for compute they paid for themselves.
 *
 * Note: native iOS/macOS local-model paths bypass the backend entirely, so
 * this constant is primarily defensive for the apps/web Ollama flow.
 */
export const LOCAL_MODEL_PROVIDERS: ReadonlySet<AIProvider> = new Set(['ollama']);

/**
 * Loose model-id heuristic for the same exemption. Covers cases where the
 * client sends a known local model id without a `provider` field (older
 * apps/web builds, custom integrations). Intentionally conservative — only
 * matches strings that unambiguously identify a local-only model family.
 */
export function isLocalModelId(modelId: string | undefined): boolean {
  if (!modelId) return false;
  const m = modelId.toLowerCase();
  // mlx-community HuggingFace repos
  if (m.startsWith('mlx-community/')) return true;
  // Ollama canonical tags for the curated catalog (qwen3:1.7b, gemma3:4b, llama3.2:3b, ministral:3b ...)
  if (/^(qwen3|gemma3|llama3\.2|ministral|phi3):/i.test(modelId)) return true;
  // Apple Foundation Models
  if (m === 'apple-foundation' || m === 'apple-intelligence') return true;
  return false;
}

/**
 * One-stop check used by billing call-sites. Returns true when the request
 * targets on-device inference and must not be billed.
 */
export function isLocalInference(opts: {
  provider?: string;
  modelId?: string;
}): boolean {
  if (opts.provider && LOCAL_MODEL_PROVIDERS.has(opts.provider as AIProvider)) {
    return true;
  }
  return isLocalModelId(opts.modelId);
}

interface ResolveModelOpts {
  userId?: string;
  provider: AIProvider;
  modelId: string;
  ollamaBaseUrl: string;
  env: ZeroEnv;
}

interface ResolvedModelConfig {
  provider: AIProvider;
  modelId: string;
}

/**
 * Check whether an Ollama instance is reachable at the given base URL.
 * Uses a short timeout to avoid blocking the request for too long.
 */
export async function isOllamaReachable(baseUrl: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Resolve the "auto" provider using the existing env-var cascade:
 * OpenRouter (if key) → Google (if key) → OpenAI (if USE_OPENAI) → Anthropic
 */
export function resolveAutoModelConfig(_env: ZeroEnv): ResolvedModelConfig {
  return { provider: 'openrouter', modelId: DEFAULT_AI_MODEL };
}

export function resolveModel(opts: ResolveModelOpts): LanguageModel {
  if (opts.provider === 'ollama') {
    if (!opts.modelId) throw new Error('AI_LOCAL_MODEL_REQUIRED');
    return createOpenAI({ baseURL: `${opts.ollamaBaseUrl}/v1`, apiKey: 'ollama' })(opts.modelId);
  }
  return createCloudModel(opts.modelId || DEFAULT_AI_MODEL, 'chat', opts.userId);
}

export function resolveModelId(opts: ResolveModelOpts): string {
  if (opts.provider === 'ollama') {
    if (!opts.modelId) throw new Error('AI_LOCAL_MODEL_REQUIRED');
    return opts.modelId;
  }
  return normalizeAITextModel(opts.modelId);
}

export function resolveModelFromSettings(
  settings: UserSettings | undefined,
  env: ZeroEnv,
  userId?: string,
): LanguageModel {
  const provider = (settings?.aiProvider ?? 'auto') as AIProvider;
  const modelId = settings?.aiModel ?? '';
  const ollamaBaseUrl = settings?.ollamaBaseUrl ?? 'http://localhost:11434';
  return resolveModel({ provider, modelId, ollamaBaseUrl, env, userId });
}
