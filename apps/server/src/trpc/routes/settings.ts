import {
  defaultUserSettings,
  mergeUserSettings,
  userSettingsSchema,
  savedMailViewsSchema,
  accountSignatureSchema,
} from '../../lib/schemas';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { readStoredSettings } from '../../lib/user-settings';
import { getZeroDB } from '../../lib/server-utils';
import { Ratelimit } from '@upstash/ratelimit';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

export const settingsRouter = router({
  get: publicProcedure
    .use(
      createRateLimiterMiddleware({
        limiter: Ratelimit.slidingWindow(120, '1m'),
        generatePrefix: ({ sessionUser }) => `ratelimit:get-settings-${sessionUser?.id}`,
      }),
    )
    .query(async ({ ctx }) => {
      if (!ctx.sessionUser)
        return { settings: defaultUserSettings, ignoredSavedMailViews: 0, settingsReadError: null };

      const { sessionUser } = ctx;
      const db = await getZeroDB(sessionUser.id);
      const result = await db.findUserSettings();

      // Returning null here when there are no settings so we can use the default settings with timezone from the browser
      if (!result)
        return { settings: defaultUserSettings, ignoredSavedMailViews: 0, settingsReadError: null };

      return readStoredSettings(result.settings);
    }),

  save: privateProcedure
    .input(userSettingsSchema.omit({ accountSignatures: true, savedMailViews: true }).partial())
    .mutation(async ({ ctx, input }) => {
      const { sessionUser } = ctx;
      const db = await getZeroDB(sessionUser.id);
      const existing = await db.findUserSettings();
      const stored = existing ? readStoredSettings(existing.settings) : null;
      if (stored?.settingsReadError) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: stored.settingsReadError });
      }
      if (stored?.ignoredSavedMailViews) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            'Some saved views could not be read. Open Saved views and save the valid views before changing other settings.',
        });
      }
      const next = mergeUserSettings(stored?.settings, input);
      if (existing) await db.updateUserSettings(next);
      else await db.insertUserSettings(next);

      return { success: true };
    }),

  saveSignature: privateProcedure
    .input(
      z.object({
        connectionId: z.string().min(1).max(255),
        value: accountSignatureSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getZeroDB(ctx.sessionUser.id);
      if (!(await db.findUserConnection(input.connectionId))) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'This mailbox is unavailable.' });
      }
      const existing = await db.findUserSettings();
      const stored = existing ? readStoredSettings(existing.settings) : null;
      if (stored?.settingsReadError) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: stored.settingsReadError });
      }
      await db.saveAccountSignature(input.connectionId, input.value);
      return { success: true };
    }),

  saveMailViews: privateProcedure
    .input(z.object({ views: savedMailViewsSchema }))
    .mutation(async ({ ctx, input }) => {
      const db = await getZeroDB(ctx.sessionUser.id);
      const existing = await db.findUserSettings();
      const stored = existing ? readStoredSettings(existing.settings) : null;
      if (stored?.settingsReadError) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: stored.settingsReadError });
      }
      for (const view of input.views) {
        const previous = stored?.settings.savedMailViews.find((item) => item.id === view.id);
        // Unchanged disconnected views remain editable or removable without blocking other views.
        if (previous && JSON.stringify(previous) === JSON.stringify(view)) continue;
        const account = await db.findUserConnection(view.connectionId);
        if (!account || account.providerId !== 'google') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Choose an available Gmail mailbox for this view.',
          });
        }
        if (
          view.labelSourceConnectionId &&
          !(await db.findUserConnection(view.labelSourceConnectionId))
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'A saved view uses an unavailable label mailbox.',
          });
        }
      }
      await db.saveMailViews(input.views);
      return { success: true };
    }),
});
