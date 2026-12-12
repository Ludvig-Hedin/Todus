import { buttonClass, REPO, SiteLink, TEXT_LINK } from '@/components/marketing/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Container, SitePage } from '@/components/marketing/site';
import { trpcClient } from '@/providers/query-provider';
import { pageMeta } from '@/lib/site-config';
import { cn } from '@/lib/utils';

export const meta = () =>
  pageMeta(
    'Ask for an invite',
    'Todus is in private beta. Tell us how you work and ask for an invite.',
    '/contact',
  );

const FIELD =
  'w-full rounded-[12px] border border-(--site-line) bg-(--site-paper) px-4 text-base text-(--site-ink) transition-colors placeholder:text-(--site-faint) hover:border-(--site-faint) focus-visible:!outline-offset-0';

const STEPS = [
  'You send the form.',
  'We read it and invite a few people at a time.',
  'When it is your turn you get an email with how to start.',
];

type Errors = Partial<Record<'name' | 'email' | 'message', string>>;

export default function Contact() {
  const openedAt = useRef(0);
  const done = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [errors, setErrors] = useState<Errors>({});

  useEffect(() => {
    openedAt.current = Date.now();
  }, []);
  useEffect(() => {
    if (state === 'sent') done.current?.focus();
  }, [state]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === 'sending') return;
    const form = event.currentTarget;
    const value = (name: string) => String(new FormData(form).get(name) ?? '').trim();

    const next: Errors = {};
    if (!value('name')) next.name = 'Write your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value('email')))
      next.email = 'Write an email address we can answer.';
    if (value('message').length < 10) next.message = 'Write a few words, at least ten letters.';
    setErrors(next);
    const first = Object.keys(next)[0];
    if (first) {
      form.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }

    setState('sending');
    try {
      // The server treats anything sent within three seconds as a robot.
      const early = 3200 - (Date.now() - openedAt.current);
      if (early > 0) await new Promise((r) => setTimeout(r, early));
      await trpcClient.contact.submit.mutate({
        firstName: value('name'),
        email: value('email'),
        message: value('message'),
        honeypot: value('website'),
        loadTime: openedAt.current,
      });
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  const field = (name: keyof Errors) => ({
    id: name,
    name,
    'aria-invalid': !!errors[name],
    'aria-describedby': errors[name] ? `${name}-error` : undefined,
    onChange: () => errors[name] && setErrors((e) => ({ ...e, [name]: undefined })),
  });
  const note = (name: keyof Errors) =>
    errors[name] && (
      <p id={`${name}-error`} className="mt-2 text-sm text-[#b3261e] dark:text-[#ff9d94]">
        {errors[name]}
      </p>
    );

  return (
    <SitePage>
      <Container className="grid gap-12 pt-14 sm:pt-20 lg:grid-cols-2 lg:gap-20">
        <div>
          <h1 className="text-balance text-[38px] font-medium leading-[1.08] tracking-[-0.032em] sm:text-[56px]">
            Ask for <br className="hidden lg:block" />
            <span className="text-(--site-faint)">an invite</span>
          </h1>
          <p className="text-(--site-soft) mt-6 max-w-[460px] text-pretty text-base leading-relaxed sm:text-lg">
            Todus is in private beta. Tell us how you work today, and we will know who to invite
            first.
          </p>
          <ol className="mt-10 max-w-[460px]">
            {STEPS.map((step, i) => (
              <li key={step} className="border-(--site-line) flex gap-4 border-t py-4 text-base">
                <span className="text-(--site-faint) tabular-nums">{`0${i + 1}`}</span>
                {step}
              </li>
            ))}
          </ol>
          <p className="text-(--site-soft) mt-6 max-w-[460px] text-pretty text-sm leading-relaxed">
            Found a bug?{' '}
            <SiteLink to={`${REPO}/issues`} className={TEXT_LINK}>
              Report it on GitHub
            </SiteLink>
            . Any other question is welcome in the form too, also about your data.
          </p>
        </div>

        <div className="grid">
          {/* The thank-you takes the form's place, so the page keeps its height. */}
          <div
            className={cn(
              'col-start-1 row-start-1 transition-opacity duration-300',
              state === 'sent' ? 'opacity-100' : 'pointer-events-none opacity-0',
            )}
            inert={state !== 'sent'}
          >
            <h2
              ref={done}
              tabIndex={-1}
              className="scroll-mt-24 text-[26px] font-medium tracking-[-0.025em] !outline-none sm:text-[34px]"
            >
              Thank you, we have it
            </h2>
            <p className="text-(--site-soft) mt-4 max-w-[440px] text-pretty text-base leading-relaxed sm:text-lg">
              We write to you when it is your turn. Until then you can look at the code or read more
              about what Todus does.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <SiteLink to="/features" className={buttonClass()}>
                See what it does
              </SiteLink>
              <SiteLink to={REPO} className={buttonClass('light')}>
                View the code
              </SiteLink>
            </div>
          </div>

          <form
            noValidate
            onSubmit={submit}
            inert={state === 'sent'}
            className={cn(
              'col-start-1 row-start-1 transition-opacity duration-300',
              state === 'sent' && 'pointer-events-none opacity-0 max-lg:hidden',
            )}
          >
            <label htmlFor="name" className="text-sm font-medium">
              Name
            </label>
            <input
              {...field('name')}
              autoComplete="name"
              maxLength={50}
              className={cn(FIELD, 'mt-2 h-12')}
            />
            {note('name')}

            <label htmlFor="email" className="mt-6 block text-sm font-medium">
              Email
            </label>
            <input
              {...field('email')}
              type="email"
              autoComplete="email"
              maxLength={200}
              className={cn(FIELD, 'mt-2 h-12')}
            />
            {note('email')}

            <label htmlFor="message" className="mt-6 block text-sm font-medium">
              What would you use Todus for?
            </label>
            <textarea
              {...field('message')}
              rows={6}
              maxLength={2000}
              className={cn(FIELD, 'mt-2 block resize-y py-3 leading-relaxed')}
            />
            {note('message')}

            {/* Robots fill this in, people never see it. */}
            <div aria-hidden className="absolute -left-[9999px]">
              <label htmlFor="website">Website</label>
              <input id="website" name="website" tabIndex={-1} autoComplete="off" />
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-3">
              <button
                type="submit"
                aria-disabled={state === 'sending'}
                className={cn(buttonClass(), 'min-w-[132px]')}
              >
                {state === 'sending' ? 'Sending…' : 'Send'}
              </button>
              <p role="status" className="text-(--site-soft) text-sm">
                {state === 'failed' && 'It did not go through. Try once more in a moment.'}
              </p>
            </div>
            <p className="text-(--site-soft) mt-6 max-w-[440px] text-pretty text-sm leading-relaxed">
              We only use this to answer you and to send an invite. Read the{' '}
              <SiteLink to="/privacy" className={TEXT_LINK}>
                privacy policy
              </SiteLink>
              .
            </p>
          </form>
        </div>
      </Container>
    </SitePage>
  );
}
