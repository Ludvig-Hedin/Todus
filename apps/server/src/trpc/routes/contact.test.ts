import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  env: { NODE_ENV: 'production', CONTACT_EMAIL: 'inbox@example.com' } as Record<string, string>,
  send: vi.fn(),
  underCap: true,
}));

vi.mock('../../env', () => ({ env: state.env }));
vi.mock('../../lib/services', () => ({
  redis: () => ({}),
  resend: () => ({ emails: { send: state.send } }),
}));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow = () => ({});
    static fixedWindow = () => ({});
    limit = async () => ({ success: state.underCap });
  },
}));
vi.mock('../trpc', async () => {
  const { initTRPC } = await import('@trpc/server');
  const t = initTRPC.create();
  return {
    router: t.router,
    publicProcedure: t.procedure,
    createRateLimiterMiddleware: () => t.middleware(({ next }) => next()),
  };
});

const { contactRouter } = await import('./contact');
const submit = (over: Record<string, unknown> = {}) =>
  contactRouter.createCaller({} as never).submit({
    firstName: ' Alma ',
    email: 'alma@example.com',
    message: 'I would like to <b>try</b> it.',
    honeypot: '',
    loadTime: Date.now() - 10_000,
    ...over,
  });

beforeEach(() => {
  state.env.CONTACT_EMAIL = 'inbox@example.com';
  state.underCap = true;
  state.send.mockReset().mockResolvedValue({ error: null });
});

describe('contact form', () => {
  it('sends to the configured inbox, with the text escaped', async () => {
    await expect(submit()).resolves.toEqual({ success: true });
    const mail = state.send.mock.calls[0]![0];
    expect(mail).toMatchObject({
      to: ['inbox@example.com'],
      replyTo: 'alma@example.com',
      subject: 'Todus: message from Alma',
    });
    expect(mail.html).toContain('&lt;b&gt;try&lt;/b&gt;');
  });

  it('thanks a robot that fills in the hidden field, and sends nothing', async () => {
    await expect(submit({ honeypot: 'https://spam.example' })).resolves.toEqual({ success: true });
    expect(state.send).not.toHaveBeenCalled();
  });

  it('refuses a form sent faster than a person can write', async () => {
    await expect(submit({ loadTime: Date.now() - 500 })).rejects.toThrow('too fast');
    await expect(submit({ firstName: '   ' })).rejects.toThrow();
    expect(state.send).not.toHaveBeenCalled();
  });

  it('never thanks anyone for a message nobody gets', async () => {
    state.send.mockResolvedValue({ error: { message: 'refused' } });
    await expect(submit()).rejects.toThrow('Could not send');
    state.env.CONTACT_EMAIL = '';
    await expect(submit()).rejects.toThrow('Could not send');
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('stops at the daily cap', async () => {
    state.underCap = false;
    await expect(submit()).rejects.toThrow('Too many messages');
    expect(state.send).not.toHaveBeenCalled();
  });
});
