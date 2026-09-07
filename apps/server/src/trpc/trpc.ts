import {
  findLegacyConnections,
  findLegacyConnection,
  getActiveConnection,
  getZeroDB,
  isMissingConnectionColorError,
} from '../lib/server-utils';
import { Ratelimit, type RatelimitConfig } from '@upstash/ratelimit';
import { resolveMailRequestScope } from '../lib/mail-request-scope';
import { createLoggingMiddleware } from '../lib/trpc-logging';
import type { HonoContext, HonoVariables } from '../ctx';
import { getConnInfo } from 'hono/cloudflare-workers';
import { initTRPC, TRPCError } from '@trpc/server';
import { env } from '../env';

import { redis } from '../lib/services';
import type { Context } from 'hono';
import superjson from 'superjson';

type TrpcContext = {
  c: Context<HonoContext>;
} & HonoVariables;

const t = initTRPC.context<TrpcContext>().create({ transformer: superjson });

const loggingMiddleware = createLoggingMiddleware();

export const router = t.router;
export const publicProcedure = t.procedure.use(loggingMiddleware);

export const privateProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const { addRequestSpan, completeRequestSpan } = await import('../lib/trace-context');

  // Start auth validation span
  const authSpan = addRequestSpan(
    ctx.c,
    'trpc_auth_validation',
    {
      hasSessionUser: !!ctx.sessionUser,
      procedure: 'private',
    },
    {
      'trpc.auth_required': 'true',
    },
  );

  if (!ctx.sessionUser) {
    if (authSpan) {
      completeRequestSpan(
        ctx.c,
        authSpan.id,
        {
          success: false,
          reason: 'no_session_user',
        },
        'UNAUTHORIZED: No session user found',
      );
    }

    throw new TRPCError({
      code: 'UNAUTHORIZED',
    });
  }

  if (authSpan) {
    completeRequestSpan(ctx.c, authSpan.id, {
      success: true,
      userId: ctx.sessionUser.id,
    });
  }

  return next({ ctx: { ...ctx, sessionUser: ctx.sessionUser } });
});

const scopedConnectionProcedure = privateProcedure
  .use(async ({ ctx, path, getRawInput, next }) => {
    const rawScope = ctx.c.req.query('connectionId');
    if (rawScope !== undefined && (!rawScope.trim() || rawScope.length > 256)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid mail account.' });
    }
    const mailScope = resolveMailRequestScope(path, await getRawInput(), rawScope);
    return next({ ctx: { ...ctx, mailScope } });
  })
  .use(async ({ ctx, next }) => next({ getRawInput: async () => ctx.mailScope.input }));

export const activeConnectionProcedure = scopedConnectionProcedure.use(async ({ ctx, next }) => {
  const { addRequestSpan, completeRequestSpan } = await import('../lib/trace-context');

  // Start connection validation span
  const connectionSpan = addRequestSpan(
    ctx.c,
    'trpc_connection_validation',
    {
      userId: ctx.sessionUser.id,
    },
    {
      'trpc.connection_required': 'true',
    },
  );

  try {
    const requestedId = ctx.mailScope.connectionId;
    const activeConnection = requestedId
      ? await (await getZeroDB(ctx.sessionUser.id))
          .findUserConnection(requestedId)
          .catch(async (error) => {
            if (!isMissingConnectionColorError(error)) throw error;
            return findLegacyConnection(ctx.sessionUser.id, requestedId);
          })
      : await getActiveConnection();

    if (!activeConnection) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No active connection found',
      });
    }

    if (connectionSpan) {
      completeRequestSpan(ctx.c, connectionSpan.id, {
        success: true,
        connectionId: activeConnection.id,
        connectionType: activeConnection.providerId,
      });
    }

    return next({ ctx: { ...ctx, activeConnection } });
  } catch (err) {
    if (err instanceof TRPCError && err.code === 'NOT_FOUND') {
      if (connectionSpan) {
        completeRequestSpan(
          ctx.c,
          connectionSpan.id,
          {
            success: false,
            reason: 'connection_not_found',
          },
          'No active connection found',
        );
      }
      throw err;
    }

    if (connectionSpan) {
      // NOT_FOUND is handled above; remaining failures are not “missing connection” by definition.
      completeRequestSpan(
        ctx.c,
        connectionSpan.id,
        {
          success: false,
          reason: 'internal_error',
        },
        err instanceof Error ? err.message : 'Failed to get active connection',
      );
    }

    // Surface the failure as INTERNAL_SERVER_ERROR. Previously we treated every
    // non-NOT_FOUND failure as "user has no usable connection" and signed them
    // out — but a transient DB blip or Hyperdrive hiccup is not unrecoverable,
    // and silently invalidating the session forces a full OAuth round-trip
    // for what should have been a retryable error.
    console.error(
      '[activeConnectionProcedure] Connection resolution failed (transient — preserving session)',
      err,
    );
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: err instanceof Error ? err.message : 'Failed to get active connection',
    });
  }
});

/** Resolves ALL connections for the user — used by multi-account endpoints */
export const multiConnectionProcedure = privateProcedure.use(async ({ ctx, next }) => {
  const db = await getZeroDB(ctx.sessionUser.id);
  const connections = await db.findManyConnections().catch(async (error) => {
    if (!isMissingConnectionColorError(error)) throw error;
    console.warn(
      '[multiConnectionProcedure] Falling back to legacy connection query because mail0_connection.color is missing',
    );
    return await findLegacyConnections(ctx.sessionUser.id);
  });

  if (!connections.length) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'No connections found',
    });
  }

  return next({ ctx: { ...ctx, connections } });
});

const permissionErrors = ['precondition check', 'insufficient permission', 'invalid credentials'];

export const activeDriverProcedure = activeConnectionProcedure.use(async ({ ctx, next }) => {
  const { activeConnection, sessionUser } = ctx;
  const res = await next({ ctx: { ...ctx } });

  if (!res.ok) {
    const errorMessage = res.error.message.toLowerCase();

    const isPermissionError = permissionErrors.some((errorType) =>
      errorMessage.includes(errorType),
    );

    if (isPermissionError) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Required scopes missing',
        cause: res.error,
      });
    }

    // Handle token expiration/refresh issues
    if (errorMessage.includes('invalid_grant')) {
      // Remove the access token and refresh token
      const db = await getZeroDB(sessionUser.id);
      await db.updateConnection(activeConnection.id, {
        accessToken: null,
        refreshToken: null,
      });

      ctx.c.header(
        'X-Zero-Redirect',
        `/settings/connections?disconnectedConnectionId=${activeConnection.id}`,
      );

      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Connection expired. Please reconnect.',
        cause: res.error,
      });
    }
  }

  return res;
});

export const createRateLimiterMiddleware = (config: {
  limiter: RatelimitConfig['limiter'];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  generatePrefix: (ctx: TrpcContext, input: any) => string;
}) =>
  t.middleware(async ({ next, ctx, input }) => {
    const finalIp = getConnInfo(ctx.c).remote.address ?? 'no-ip';
    const prefix = config.generatePrefix(ctx, input);

    try {
      const ratelimiter = new Ratelimit({
        redis: redis(),
        limiter: config.limiter,
        analytics: true,
        prefix,
      });
      const { success, limit, reset, remaining } = await ratelimiter.limit(finalIp);

      ctx.c.res.headers.append('X-RateLimit-Limit', limit.toString());
      ctx.c.res.headers.append('X-RateLimit-Remaining', remaining.toString());
      ctx.c.res.headers.append('X-RateLimit-Reset', reset.toString());

      if (!success) {
        console.log(`Rate limit exceeded for IP ${finalIp}.`);
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many requests. Please try again later.',
        });
      }
    } catch (error) {
      const canBypassInDev = env.NODE_ENV === 'local' || env.NODE_ENV === 'development';

      if (!canBypassInDev) throw error;

      console.warn(
        `Rate limiter unavailable for ${prefix}. Continuing without rate limiting.`,
        error,
      );
      ctx.c.res.headers.append('X-RateLimit-Bypass', 'redis-unavailable');
    }

    return next();
  });
