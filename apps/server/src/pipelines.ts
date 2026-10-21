/*
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import {
  userSettingsSchema,
  defaultAssistantAutomationPolicy,
  type AssistantAutomationPolicy,
} from './lib/schemas';
import {
  createDefaultWorkflows,
  type WorkflowContext,
} from './thread-workflow-utils/workflow-engine';
import { connectionToDriver, getThread, getZeroAgent, getZeroDB } from './lib/server-utils';
import { getServiceAccount } from './lib/factories/google-subscription.factory';
import { syncGmailHistory } from './lib/gmail-history-sync';
import { GoogleMailManager } from './lib/driver/google';
import { DurableObject } from 'cloudflare:workers';
import { bulkDeleteKeys } from './lib/bulk-delete';
import { Effect, Console, Logger } from 'effect';
import { initTracing } from './lib/tracing';
import { connection } from './db/schema';
import { EProviders } from './types';
import type { ZeroEnv } from './env';
import { EPrompts } from './types';
import { eq } from 'drizzle-orm';
import { createDb } from './db';

// Configure pretty logger to stderr
export const loggerLayer = Logger.add(Logger.prettyLogger({ stderr: true }));

const isValidUUID = (str: string): boolean => {
  const regex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return regex.test(str);
};

/**
 * Resolve the user's assistant automation policy, falling back to the default
 * on any failure (missing user, missing settings row, parse error, or DB
 * error). Shared by both the Effect and imperative thread-workflow paths so the
 * fetch + fallback logic lives in one place.
 */
async function getUserAutomationPolicy(
  userId: string | null | undefined,
): Promise<AssistantAutomationPolicy> {
  try {
    if (!userId) return defaultAssistantAutomationPolicy;
    const zeroDB = await getZeroDB(userId);
    const settingsRow = await zeroDB.findUserSettings();
    if (!settingsRow) return defaultAssistantAutomationPolicy;
    const parsed = userSettingsSchema.safeParse(settingsRow.settings);
    return parsed.success
      ? parsed.data.assistantAutomationPolicy
      : defaultAssistantAutomationPolicy;
  } catch (error) {
    console.error('[THREAD_WORKFLOW] Failed to fetch automation policy:', error);
    return defaultAssistantAutomationPolicy;
  }
}

const validateArguments = (
  params: MainWorkflowParams,
  serviceAccount: { project_id: string },
): Effect.Effect<string, MainWorkflowError> =>
  Effect.gen(function* () {
    yield* Console.log('[MAIN_WORKFLOW] Validating arguments');
    const regex = new RegExp(
      `projects/${serviceAccount.project_id}/subscriptions/notifications__([a-z0-9-]+)`,
    );
    const match = params.subscriptionName.toString().match(regex);
    if (!match) {
      yield* Console.log('[MAIN_WORKFLOW] Invalid subscription name:', params.subscriptionName);
      return yield* Effect.fail({
        _tag: 'InvalidSubscriptionName' as const,
        subscriptionName: params.subscriptionName,
      });
    }
    const [, connectionId] = match;
    yield* Console.log('[MAIN_WORKFLOW] Extracted connectionId:', connectionId);
    return connectionId;
  });

// Helper function for generating prompt names
export const getPromptName = (connectionId: string, prompt: EPrompts) => {
  return `${connectionId}-${prompt}`;
};

export type ZeroWorkflowParams = {
  connectionId: string;
  historyId: string;
  nextHistoryId: string;
  subscriptionName?: string;
};

export type ThreadWorkflowParams = {
  connectionId: string;
  threadId: string;
  providerId: string;
};

export type MainWorkflowParams = {
  providerId: string;
  historyId: string;
  subscriptionName: string;
};

export enum EWorkflowType {
  MAIN = 'main',
  THREAD = 'thread',
  ZERO = 'zero',
}

export type WorkflowParams =
  | { workflowType: 'main'; params: MainWorkflowParams }
  | { workflowType: 'thread'; params: ThreadWorkflowParams }
  | { workflowType: 'zero'; params: ZeroWorkflowParams };

export type MainWorkflowError =
  | { _tag: 'MissingEnvironmentVariable'; variable: string }
  | { _tag: 'InvalidSubscriptionName'; subscriptionName: string }
  | { _tag: 'InvalidConnectionId'; connectionId: string }
  | { _tag: 'UnsupportedProvider'; providerId: string }
  | { _tag: 'WorkflowCreationFailed'; error: unknown };

export type ZeroWorkflowError =
  | { _tag: 'HistoryAlreadyProcessing'; connectionId: string; historyId: string }
  | { _tag: 'ConnectionNotFound'; connectionId: string }
  | { _tag: 'ConnectionNotAuthorized'; connectionId: string }
  | { _tag: 'HistoryNotFound'; historyId: string; connectionId: string }
  | { _tag: 'UnsupportedProvider'; providerId: string }
  | { _tag: 'DatabaseError'; error: unknown }
  | { _tag: 'GmailApiError'; error: unknown }
  | { _tag: 'WorkflowCreationFailed'; error: unknown }
  | { _tag: 'LabelModificationFailed'; error: unknown; threadId: string };

export type ThreadWorkflowError =
  | { _tag: 'ConnectionNotFound'; connectionId: string }
  | { _tag: 'ConnectionNotAuthorized'; connectionId: string }
  | { _tag: 'ThreadNotFound'; threadId: string }
  | { _tag: 'UnsupportedProvider'; providerId: string }
  | { _tag: 'DatabaseError'; error: unknown }
  | { _tag: 'GmailApiError'; error: unknown }
  | { _tag: 'VectorizationError'; error: unknown }
  | { _tag: 'WorkflowCreationFailed'; error: unknown };

export type UnsupportedWorkflowError = { _tag: 'UnsupportedWorkflow'; workflowType: never };

export type WorkflowError =
  MainWorkflowError | ZeroWorkflowError | ThreadWorkflowError | UnsupportedWorkflowError;

export class WorkflowRunner extends DurableObject<ZeroEnv> {
  private historyQueue: Promise<unknown> = Promise.resolve();
  constructor(state: DurableObjectState, env: ZeroEnv) {
    super(state, env);
  }

  /**
   * This function runs the main workflow. The main workflow is responsible for processing incoming messages from a Pub/Sub subscription and passing them to the appropriate pipeline.
   * It validates the subscription name and extracts the connection ID.
   * @param params
   * @returns
   */
  public runMainWorkflow(params: MainWorkflowParams) {
    const tracer = initTracing();
    const span = tracer.startSpan('workflow_main', {
      attributes: {
        'provider.id': params.providerId,
        'history.id': params.historyId,
        'subscription.name': params.subscriptionName,
      },
    });

    return Effect.gen(this, function* () {
      yield* Console.log('[MAIN_WORKFLOW] Starting workflow with payload:', params);

      const { providerId, historyId } = params;

      const serviceAccount = getServiceAccount();

      const connectionId = yield* validateArguments(params, serviceAccount);
      span.setAttributes({ 'connection.id': connectionId });

      if (!isValidUUID(connectionId)) {
        yield* Console.log('[MAIN_WORKFLOW] Invalid connection id format:', connectionId);
        span.setAttributes({ 'error.type': 'invalid_connection_id' });
        return yield* Effect.fail({
          _tag: 'InvalidConnectionId' as const,
          connectionId,
        });
      }

      const previousHistoryId = yield* Effect.tryPromise({
        try: () => this.env.gmail_history_id.get(connectionId),
        catch: () => ({
          _tag: 'WorkflowCreationFailed' as const,
          error: 'Failed to get history ID',
        }),
      }).pipe(Effect.orElse(() => Effect.succeed(null)));

      span.setAttributes({ 'history.previous_id': previousHistoryId || 'none' });

      if (providerId === EProviders.google) {
        yield* Console.log('[MAIN_WORKFLOW] Processing Google provider workflow');
        yield* Console.log('[MAIN_WORKFLOW] Previous history ID:', previousHistoryId);

        const zeroWorkflowParams = {
          connectionId,
          historyId: previousHistoryId || historyId,
          nextHistoryId: historyId,
          subscriptionName: params.subscriptionName,
        };

        const result = yield* Effect.tryPromise({
          try: async () => {
            const runner = this.env.WORKFLOW_RUNNER.get(
              this.env.WORKFLOW_RUNNER.idFromName(`gmail-history:${connectionId}`),
            );
            return runner.runZeroWorkflow(zeroWorkflowParams);
          },
          catch: (error) => ({ _tag: 'WorkflowCreationFailed' as const, error }),
        });

        yield* Console.log('[MAIN_WORKFLOW] Zero workflow result:', result);
        span.setAttributes({
          'workflow.result': typeof result === 'string' ? result : JSON.stringify(result),
        });
      } else {
        yield* Console.log('[MAIN_WORKFLOW] Unsupported provider:', providerId);
        span.setAttributes({ 'error.type': 'unsupported_provider' });
        return yield* Effect.fail({
          _tag: 'UnsupportedProvider' as const,
          providerId,
        });
      }

      yield* Console.log('[MAIN_WORKFLOW] Workflow completed successfully');
      span.setAttributes({ 'workflow.success': true });
      return 'Workflow completed successfully';
    }).pipe(
      Effect.tap(() => Effect.sync(() => span.end())),
      Effect.tapError((error) =>
        Effect.sync(() => {
          span.recordException(error as unknown as Error);
          span.setStatus({ code: 2, message: String(error) });
          span.end();
        }),
      ),
      Effect.tapError((error) => Console.log('[MAIN_WORKFLOW] Error in workflow:', error)),
      Effect.provide(loggerLayer),
      Effect.runPromise,
    );
  }

  public runZeroWorkflow(params: ZeroWorkflowParams): Promise<string> {
    const run = this.historyQueue.then(() => this.syncConnectionHistory(params));
    this.historyQueue = run.catch(() => undefined);
    return run;
  }

  private async syncConnectionHistory(params: ZeroWorkflowParams): Promise<string> {
    const { connectionId, subscriptionName } = params;
    if (!subscriptionName)
      throw new Error('A Gmail sync continuation is missing its subscription.');
    const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);
    const foundConnection = await db.query.connection
      .findFirst({
        where: eq(connection.id, connectionId),
      })
      .finally(() => conn.end());
    if (!foundConnection) throw new Error(`Connection ${connectionId} was not found.`);
    const driver = connectionToDriver(foundConnection);
    if (!(driver instanceof GoogleMailManager))
      throw new Error('Gmail sync needs a Google account.');
    const result = await syncGmailHistory({
      connectionId,
      driver,
      env: this.env,
      storage: this.ctx.storage,
      enqueue: () =>
        this.env.thread_queue.send({
          providerId: EProviders.google,
          historyId: params.nextHistoryId,
          subscriptionName,
        }),
    });
    // Automation remains best effort for new arrivals. Full recovery only refreshes mail data.
    // AI workflows (auto-drafts written to Gmail, summaries, labels) are opt-in per
    // environment, so turning on push delivery doesn't also start paid AI work.
    if (this.env.THREAD_AI_AUTOMATION !== 'true') {
      return result.recovering ? 'Gmail recovery continued' : 'Gmail history synced';
    }
    await Effect.runPromise(
      Effect.allSuccesses(
        result.newThreads.map((threadId) =>
          Effect.tryPromise(() =>
            this.runThreadWorkflow({
              connectionId,
              threadId,
              providerId: EProviders.google,
            }),
          ),
        ),
        { concurrency: 4 },
      ),
    );
    return result.recovering ? 'Gmail recovery continued' : 'Gmail history synced';
  }

  public runThreadWorkflow(params: ThreadWorkflowParams) {
    return Effect.gen(this, function* () {
      yield* Console.log('[THREAD_WORKFLOW] Starting workflow with payload:', params);
      const { connectionId, threadId, providerId } = params;
      const keysToDelete: string[] = [];

      if (providerId === EProviders.google) {
        yield* Console.log('[THREAD_WORKFLOW] Processing Google provider workflow');
        const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);

        const foundConnection = yield* Effect.tryPromise({
          try: async () => {
            console.log('[THREAD_WORKFLOW] Finding connection:', connectionId);
            const [foundConnection] = await db
              .select()
              .from(connection)
              .where(eq(connection.id, connectionId.toString()));
            if (!foundConnection) {
              throw new Error(`Connection not found ${connectionId}`);
            }
            if (!foundConnection.accessToken || !foundConnection.refreshToken) {
              throw new Error(`Connection is not authorized ${connectionId}`);
            }
            console.log('[THREAD_WORKFLOW] Found connection:', foundConnection.id);
            return foundConnection;
          },
          catch: (error) => ({ _tag: 'DatabaseError' as const, error }),
        });

        yield* Effect.tryPromise({
          try: async () => conn.end(),
          catch: (error) => ({ _tag: 'DatabaseError' as const, error }),
        });

        const thread = yield* Effect.tryPromise({
          try: async () => {
            console.log('[THREAD_WORKFLOW] Getting thread:', threadId);
            const { result: thread } = await getThread(foundConnection.id, threadId.toString());
            console.log('[THREAD_WORKFLOW] Found thread with messages:', thread.messages.length);
            return thread;
          },
          catch: (error) => ({ _tag: 'GmailApiError' as const, error }),
        });

        if (!thread.messages || thread.messages.length === 0) {
          yield* Console.log('[THREAD_WORKFLOW] Thread has no messages, skipping processing');
          // Add thread processing key to cleanup list
          keysToDelete.push(threadId.toString());
          return 'Thread has no messages';
        }

        // Fetch user automation policy to gate which workflows run.
        // `getUserAutomationPolicy` already returns the default on any internal
        // failure; the single `Effect.orElse` here is the only remaining
        // fallback (covers the unlikely case the promise itself rejects).
        const automationPolicy = yield* Effect.tryPromise(() =>
          getUserAutomationPolicy(foundConnection.userId),
        ).pipe(Effect.orElse(() => Effect.succeed(defaultAssistantAutomationPolicy)));

        // Initialize workflow engine with default workflows
        const workflowEngine = createDefaultWorkflows(automationPolicy);

        // Create workflow context
        const workflowContext: WorkflowContext = {
          connectionId: connectionId.toString(),
          threadId: threadId.toString(),
          thread,
          foundConnection,
          results: new Map<string, unknown>(),
          env: this.env,
        };

        // Execute configured workflows using the workflow engine
        const workflowResults = yield* Effect.tryPromise({
          try: async () => {
            // Execute all workflows registered in the engine
            const workflowNames = workflowEngine.getWorkflowNames();

            const { results, errors } = await workflowEngine.executeWorkflowChain(
              workflowNames,
              workflowContext,
            );

            return { results, errors };
          },
          catch: (error) => ({ _tag: 'WorkflowCreationFailed' as const, error }),
        });

        // Clear workflow context after execution
        workflowEngine.clearContext(workflowContext);

        // Log workflow results
        const successfulSteps = Array.from(workflowResults.results.keys());
        const failedSteps = Array.from(workflowResults.errors.keys());

        if (successfulSteps.length > 0) {
          yield* Console.log('[THREAD_WORKFLOW] Successfully executed steps:', successfulSteps);
        }

        if (failedSteps.length > 0) {
          yield* Console.log('[THREAD_WORKFLOW] Failed steps:', failedSteps);
          // Log errors efficiently using forEach to avoid nested iteration
          workflowResults.errors.forEach((error, stepId) => {
            console.log(`[THREAD_WORKFLOW] Error in step ${stepId}:`, error.message);
          });
        }

        // Add thread processing key to cleanup list
        keysToDelete.push(threadId.toString());

        // Bulk delete all collected keys
        if (keysToDelete.length > 0) {
          yield* Effect.tryPromise({
            try: async () => {
              console.log('[THREAD_WORKFLOW] Bulk deleting keys:', keysToDelete);
              const result = await bulkDeleteKeys(keysToDelete);
              console.log('[THREAD_WORKFLOW] Bulk delete result:', result);
              return result;
            },
            catch: (error) => ({ _tag: 'DatabaseError' as const, error }),
          }).pipe(
            Effect.orElse(() => Effect.succeed({ successful: 0, failed: keysToDelete.length })),
          );
        }

        yield* Console.log('[THREAD_WORKFLOW] Thread processing complete');
        return 'Thread workflow completed successfully';
      } else {
        yield* Console.log('[THREAD_WORKFLOW] Unsupported provider:', providerId);
        return yield* Effect.fail({
          _tag: 'UnsupportedProvider' as const,
          providerId,
        });
      }
    }).pipe(
      Effect.tapError((error) => Console.log('[THREAD_WORKFLOW] Error in workflow:', error)),
      Effect.catchAll((error) => {
        // Clean up thread processing flag on error using bulk delete
        return Effect.tryPromise({
          try: async () => {
            console.log(
              '[THREAD_WORKFLOW] Clearing processing flag for thread after error:',
              params.threadId,
            );
            const result = await bulkDeleteKeys([params.threadId.toString()]);
            console.log('[THREAD_WORKFLOW] Error cleanup result:', result);
            return result;
          },
          catch: () => ({
            _tag: 'DatabaseError' as const,
            error: 'Failed to cleanup thread processing flag',
          }),
        }).pipe(
          Effect.orElse(() => Effect.succeed({ successful: 0, failed: 1 })),
          Effect.flatMap(() => Effect.fail(error)),
        );
      }),
      Effect.provide(loggerLayer),
    );
  }

  /** Testing workflows without Effect */
  public runThreadWorkflowWithoutEffect(params: ThreadWorkflowParams): Promise<string> {
    return this.runThreadWorkflowWithoutEffectImpl(params);
  }

  private async runThreadWorkflowWithoutEffectImpl(params: ThreadWorkflowParams): Promise<string> {
    try {
      console.log('[THREAD_WORKFLOW] Starting workflow with payload:', params);
      const { connectionId, threadId, providerId } = params;
      const keysToDelete: string[] = [];

      if (providerId === EProviders.google) {
        console.log('[THREAD_WORKFLOW] Processing Google provider workflow');
        const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);

        let foundConnection;
        try {
          console.log('[THREAD_WORKFLOW] Finding connection:', connectionId);
          const [connectionRecord] = await db
            .select()
            .from(connection)
            .where(eq(connection.id, connectionId.toString()));

          if (!connectionRecord) {
            throw new Error(`Connection not found ${connectionId}`);
          }
          if (!connectionRecord.accessToken || !connectionRecord.refreshToken) {
            throw new Error(`Connection is not authorized ${connectionId}`);
          }
          console.log('[THREAD_WORKFLOW] Found connection:', connectionRecord.id);
          foundConnection = connectionRecord;
        } catch (error) {
          console.error('[THREAD_WORKFLOW] Database error:', error);
          throw { _tag: 'DatabaseError' as const, error };
        } finally {
          try {
            await conn.end();
          } catch (error) {
            console.error('[THREAD_WORKFLOW] Failed to close connection:', error);
          }
        }

        let thread;
        try {
          console.log('[THREAD_WORKFLOW] Getting thread:', threadId);
          const { result } = await getThread(connectionId.toString(), threadId.toString());
          console.log('[THREAD_WORKFLOW] Found thread with messages:', result.messages.length);
          thread = result;
        } catch (error) {
          console.error('[THREAD_WORKFLOW] Gmail API error:', error);
          throw { _tag: 'GmailApiError' as const, error };
        }

        if (!thread.messages || thread.messages.length === 0) {
          console.log('[THREAD_WORKFLOW] Thread has no messages, skipping processing');
          keysToDelete.push(threadId.toString());
          return 'Thread has no messages';
        }

        const automationPolicy = await getUserAutomationPolicy(foundConnection.userId);

        const workflowEngine = createDefaultWorkflows(automationPolicy);

        const workflowContext: WorkflowContext = {
          connectionId: connectionId.toString(),
          threadId: threadId.toString(),
          thread,
          foundConnection,
          results: new Map<string, unknown>(),
          env: this.env,
        };

        let workflowResults;
        try {
          const allResults = new Map<string, unknown>();
          const allErrors = new Map<string, Error>();

          const workflowNames = workflowEngine.getWorkflowNames();

          for (const workflowName of workflowNames) {
            console.log(`[THREAD_WORKFLOW] Executing workflow: ${workflowName}`);

            try {
              const { results, errors } = await workflowEngine.executeWorkflow(
                workflowName,
                workflowContext,
              );

              results.forEach((value, key) => allResults.set(key, value));
              errors.forEach((value, key) => allErrors.set(key, value));

              console.log(`[THREAD_WORKFLOW] Completed workflow: ${workflowName}`);
            } catch (error) {
              console.error(`[THREAD_WORKFLOW] Failed to execute workflow ${workflowName}:`, error);
              const errorObj = error instanceof Error ? error : new Error(String(error));
              allErrors.set(workflowName, errorObj);
            }
          }

          workflowResults = { results: allResults, errors: allErrors };
        } catch (error) {
          console.error('[THREAD_WORKFLOW] Workflow creation failed:', error);
          throw { _tag: 'WorkflowCreationFailed' as const, error };
        }

        workflowEngine.clearContext(workflowContext);

        const successfulSteps = Array.from(workflowResults.results.keys());
        const failedSteps = Array.from(workflowResults.errors.keys());

        if (successfulSteps.length > 0) {
          console.log('[THREAD_WORKFLOW] Successfully executed steps:', successfulSteps);
        }

        if (failedSteps.length > 0) {
          console.log('[THREAD_WORKFLOW] Failed steps:', failedSteps);
          workflowResults.errors.forEach((error, stepId) => {
            console.log(`[THREAD_WORKFLOW] Error in step ${stepId}:`, error.message);
          });
        }

        keysToDelete.push(threadId.toString());

        if (keysToDelete.length > 0) {
          try {
            console.log('[THREAD_WORKFLOW] Bulk deleting keys:', keysToDelete);
            const result = await bulkDeleteKeys(keysToDelete);
            console.log('[THREAD_WORKFLOW] Bulk delete result:', result);
          } catch (error) {
            console.error('[THREAD_WORKFLOW] Failed to bulk delete keys:', error);
          }
        }

        console.log('[THREAD_WORKFLOW] Thread processing complete');
        return 'Thread workflow completed successfully';
      } else {
        console.log('[THREAD_WORKFLOW] Unsupported provider:', providerId);
        throw { _tag: 'UnsupportedProvider' as const, providerId };
      }
    } catch (error) {
      console.error('[THREAD_WORKFLOW] Error in workflow:', error);

      try {
        console.log(
          '[THREAD_WORKFLOW] Clearing processing flag for thread after error:',
          params.threadId,
        );
        const result = await bulkDeleteKeys([params.threadId.toString()]);
        console.log('[THREAD_WORKFLOW] Error cleanup result:', result);
      } catch (cleanupError) {
        console.error('[THREAD_WORKFLOW] Failed to cleanup thread processing flag:', cleanupError);
      }

      throw error;
    }
  }
}
