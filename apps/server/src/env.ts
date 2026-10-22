import type { ThinkingMCP, ThreadSyncWorker, WorkflowRunner, ZeroDB, ZeroMCP } from './main';
import type { ShardRegistry, ZeroAgent, ZeroDriver } from './routes/agent';

import { env as _env } from 'cloudflare:workers';
import type { QueryableHandler } from 'dormroom';

export type ZeroEnv = {
  AI_SPEND_GUARD: DurableObjectNamespace<import('./lib/ai-budget-guard').AISpendGuard>;
  AI_DAILY_BUDGET_USD?: string;
  AI_MONTHLY_BUDGET_USD?: string;
  JEV_LABEL_PILOT_ENABLED?: 'true' | 'false';
  TYPESAFE_API_KEY?: string;
  ZERO_DRIVER: DurableObjectNamespace<ZeroDriver & QueryableHandler>;
  SHARD_REGISTRY: DurableObjectNamespace<ShardRegistry & QueryableHandler>;
  ZERO_DB: DurableObjectNamespace<ZeroDB>;
  ZERO_AGENT: DurableObjectNamespace<ZeroAgent>;
  ZERO_MCP: DurableObjectNamespace<ZeroMCP & QueryableHandler>;
  THINKING_MCP: DurableObjectNamespace<ThinkingMCP & QueryableHandler>;
  WORKFLOW_RUNNER: DurableObjectNamespace<WorkflowRunner & QueryableHandler>;

  THREAD_SYNC_WORKER: DurableObjectNamespace<ThreadSyncWorker>;
  SYNC_THREADS_WORKFLOW: Workflow;
  SYNC_THREADS_COORDINATOR_WORKFLOW: Workflow;
  HYPERDRIVE: { connectionString: string };
  pending_emails_status: KVNamespace;
  pending_emails_payload: KVNamespace;
  scheduled_emails: KVNamespace;
  send_email_queue: Queue;
  snoozed_emails: KVNamespace;
  gmail_sub_age: KVNamespace;
  subscribe_queue: Queue;
  AI: Ai;
  gmail_history_id: KVNamespace;
  gmail_processing_threads: KVNamespace;
  subscribed_accounts: KVNamespace;
  connection_labels: KVNamespace;
  prompts_storage: KVNamespace;
  NODE_ENV: 'local' | 'development' | 'production';
  /** Local dev default from wrangler `vars`; production uses secrets / dashboard. */
  JWT_SECRET: string;
  ELEVENLABS_API_KEY: string;
  DISABLE_CALLS: 'true' | '';
  DROP_AGENT_TABLES: 'true' | 'false';
  THREAD_SYNC_MAX_COUNT: string;
  THREAD_SYNC_LOOP: 'false' | 'true';
  DISABLE_WORKFLOWS: 'true' | 'false';
  /** 'true' runs AI thread workflows (auto-drafts, summaries, labels) on pushed new mail. */
  THREAD_AI_AUTOMATION?: 'true' | 'false';
  AUTORAG_ID: string;
  USE_OPENAI: 'true' | 'false';
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN: string;
  BASE_URL: string;
  VITE_PUBLIC_APP_URL: string;
  DATABASE_URL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  RESEND_API_KEY: string;
  VITE_PUBLIC_POSTHOG_KEY: string;
  VITE_PUBLIC_POSTHOG_HOST: string;
  COOKIE_DOMAIN: string;
  BETTER_AUTH_TRUSTED_ORIGINS: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  GOOGLE_APPLICATION_CREDENTIALS: string;
  HISTORY_OFFSET: string;
  ZERO_CLIENT_ID: string;
  ZERO_CLIENT_SECRET: string;
  VITE_PUBLIC_BACKEND_URL: string;
  REDIS_URL: string;
  REDIS_TOKEN: string;
  OPENAI_API_KEY: string;
  BRAIN_URL: string;
  COMPOSIO_API_KEY: string;
  GROQ_API_KEY: string;
  EARLY_ACCESS_ENABLED: string;
  GOOGLE_GENERATIVE_AI_API_KEY: string;
  AUTUMN_SECRET_KEY: string;
  /** Optional shared secret for verifying Autumn webhook signatures. */
  AUTUMN_WEBHOOK_SECRET?: string;
  /** "true" enables LLM-generated verb-first action lines on briefing rows. */
  ASSISTANT_ACTION_LINE_ENABLED?: string;
  AI_SYSTEM_PROMPT: string;
  PERPLEXITY_API_KEY: string;
  TAVILY_API_KEY: string;
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_PHONE_NUMBER: string;
  VITE_PUBLIC_ELEVENLABS_AGENT_ID: string;
  REACT_SCAN: string;
  MICROSOFT_CLIENT_ID: string;
  MICROSOFT_CLIENT_SECRET: string;
  VOICE_SECRET: string;
  ARCADE_API_KEY: string;
  OPENAI_MODEL: string;
  OPENAI_MINI_MODEL: string;
  ANTHROPIC_API_KEY: string;
  GOOGLE_S_ACCOUNT: string;
  AXIOM_API_TOKEN: string;
  AXIOM_DATASET: string;
  THREADS_BUCKET: R2Bucket;
  thread_queue: Queue;
  VECTORIZE: VectorizeIndex;
  VECTORIZE_MESSAGE: VectorizeIndex;
  DEV_PROXY: string;
  MEET_AUTH_HEADER: string;
  MEET_API_URL: string;
  ENABLE_MEET: 'true' | 'false';
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_HEADERS?: string;
  OTEL_SERVICE_NAME?: string;
  DD_API_KEY: string;
  DD_APP_KEY: string;
  DD_SITE: string;
  DEFAULT_MODEL: string;
  OPENROUTER_API_KEY: string;
  OPENROUTER_API_SECRET?: string;
  DUB_API_KEY?: string;
  APPLE_CLIENT_ID: string;
  APPLE_TEAM_ID: string;
  APPLE_KEY_ID: string;
  APPLE_PRIVATE_KEY: string;
  /** Mem0 API key for persistent AI memory — set via Cloudflare secrets, never in client code */
  MEM0_API_KEY: string;
  /** Recall.ai API key for meeting bot / recording */
  RECALL_API_KEY: string;
  /** Recall.ai API base URL (default: us-west-2) */
  RECALL_API_BASE_URL: string;
  /** Optional shared secret for verifying Recall.ai webhook signatures */
  RECALL_WEBHOOK_SECRET?: string;
  /** Optional shared secret that enables the temporary admin migration endpoint. */
  ADMIN_RUN_MIGRATIONS_TOKEN?: string;
  /** Fast (cheap) model overrides for low-complexity tasks (compose, title, summary). */
  FAST_MODEL_ANTHROPIC?: string;
  FAST_MODEL_OPENAI?: string;
  FAST_MODEL_GOOGLE?: string;
  /**
   * VAPID keys for Web Push (RFC 8292). Generate with
   * `npx web-push generate-vapid-keys`. The public key is also exposed to the
   * web client as VITE_PUBLIC_VAPID_PUBLIC_KEY. When unset, push sending is a
   * no-op (logged) so the app runs without push configured. Set the private
   * key via `wrangler secret put VAPID_PRIVATE_KEY` in production.
   */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** `mailto:` or https subject for the VAPID JWT (push service contact). */
  VAPID_SUBJECT?: string;
  /** Public VAPID key exposed to the web client for PushManager.subscribe(). */
  VITE_PUBLIC_VAPID_PUBLIC_KEY?: string;
};

export const env = new Proxy(_env as ZeroEnv, {
  get(target, prop: string) {
    const globalEnv = (globalThis as any).__ZERO_ENV__;
    if (globalEnv && prop in globalEnv) {
      return globalEnv[prop as keyof ZeroEnv];
    }
    return target[prop as keyof ZeroEnv];
  }
});

export function setEnv(newEnv: ZeroEnv) {
  (globalThis as any).__ZERO_ENV__ = newEnv;
}
