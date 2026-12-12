import { createRateLimiterMiddleware, publicProcedure, router } from '../trpc';
import { redis, resend } from '../../lib/services';
import { Ratelimit } from '@upstash/ratelimit';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

const failed = () =>
  new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Could not send your message. Please try again.',
  });

/**
 * Where the form is delivered: the Wrangler secret `CONTACT_EMAIL`. todus.app has
 * no mailbox of its own, so there is no address to fall back to. Without the
 * secret the visitor is told that it failed instead of being thanked.
 */
const contactInbox = () => {
  const inbox = (env as unknown as { CONTACT_EMAIL?: string }).CONTACT_EMAIL?.trim();
  if (!inbox) {
    console.error('[contact] CONTACT_EMAIL is not set');
    throw failed();
  }
  return inbox;
};

/** At most this many emails a day from everyone together, however many addresses a robot has. */
const DAILY_CAP = 50;
const underDailyCap = async () => {
  if (env.NODE_ENV === 'local' || env.NODE_ENV === 'development') return true;
  const { success } = await new Ratelimit({
    redis: redis(),
    limiter: Ratelimit.fixedWindow(DAILY_CAP, '1d'),
    prefix: 'ratelimit:contact-submit-all',
  }).limit('everyone');
  return success;
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const contactRouter = router({
  submit: publicProcedure
    .use(
      createRateLimiterMiddleware({
        generatePrefix: () => 'ratelimit:contact-submit',
        limiter: Ratelimit.slidingWindow(5, '1h'),
      }),
    )
    .input(
      z.object({
        firstName: z.string().trim().min(1).max(50),
        lastName: z.string().trim().max(50).optional(),
        email: z.string().trim().email().max(200),
        phone: z.string().trim().max(30).optional(),
        message: z.string().trim().min(10).max(2000),
        // Accepted when filled in, so a robot gets a plain yes and learns nothing.
        honeypot: z.string().max(500),
        loadTime: z.number().int().positive(),
      }),
    )
    .mutation(async ({ input }) => {
      // Bot check: honeypot field must be empty
      if (input.honeypot.length > 0) {
        return { success: true };
      }

      // Timing check: genuine users take >3 seconds to fill out a form. A negative
      // time only means the visitor's clock runs ahead of ours, so it passes.
      const elapsed = Date.now() - input.loadTime;
      if (elapsed >= 0 && elapsed < 3000) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Submission too fast. Please try again.',
        });
      }

      const inbox = contactInbox();
      if (!(await underDailyCap())) {
        console.error('[contact] daily cap reached');
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many messages today. Please try again tomorrow.',
        });
      }

      const name = [input.firstName, input.lastName].filter(Boolean).join(' ');
      const safe = {
        name: escapeHtml(name),
        email: escapeHtml(input.email),
        phone: escapeHtml(input.phone ?? ''),
        message: escapeHtml(input.message),
      };

      const r = resend();
      const { error } = await r.emails.send({
        from: 'Todus <onboarding@todus.app>',
        to: [inbox],
        replyTo: input.email,
        subject: `Todus: message from ${name.replace(/[\r\n]+/g, ' ')}`,
        html: `
          <h2 style="font-family:sans-serif;font-size:18px;margin-bottom:16px">New message from the form on todus.app</h2>
          <table style="font-family:sans-serif;font-size:14px;border-collapse:collapse">
            <tr><td style="padding:4px 12px 4px 0;color:#666;font-weight:500">Name</td><td>${safe.name}</td></tr>
            <tr><td style="padding:4px 12px 4px 0;color:#666;font-weight:500">Email</td><td><a href="mailto:${safe.email}">${safe.email}</a></td></tr>
            ${input.phone ? `<tr><td style="padding:4px 12px 4px 0;color:#666;font-weight:500">Phone</td><td>${safe.phone}</td></tr>` : ''}
          </table>
          <hr style="margin:16px 0;border:none;border-top:1px solid #eee" />
          <p style="font-family:sans-serif;font-size:14px;color:#666;margin-bottom:8px;font-weight:500">Message</p>
          <p style="font-family:sans-serif;font-size:14px;white-space:pre-wrap">${safe.message}</p>
        `,
      });

      // Resend reports a refused email in the result instead of throwing, and the
      // visitor should not be thanked for a request nobody received.
      if (error) {
        console.error('[contact] email not sent', error.message);
        throw failed();
      }

      return { success: true };
    }),
});
