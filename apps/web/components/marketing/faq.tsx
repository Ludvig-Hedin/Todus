import { useId, useState, type ReactNode } from 'react';
import { REPO, SiteLink, TEXT_LINK } from './link';
import { cn } from '@/lib/utils';

export type Question = { q: string; a: ReactNode };

export const BETA_QUESTIONS: Question[] = [
  {
    q: 'Can I use Todus today?',
    a: 'Only with an invite. Todus is in private beta while we build it, so we let people in a few at a time. If you already have an account you can sign in as usual.',
  },
  {
    q: 'How do I get an invite?',
    a: (
      <>
        Use the{' '}
        <SiteLink to="/contact" className={TEXT_LINK}>
          invite form
        </SiteLink>{' '}
        and tell us a little about how you work. We read every request.
      </>
    ),
  },
  {
    q: 'What does under construction mean?',
    a: 'Things change often, and some of them will break. Keep your usual mail app close for now.',
  },
];

export const PRODUCT_QUESTIONS: Question[] = [
  {
    q: 'Which email accounts work?',
    a: 'Gmail and Google Workspace. You can connect several accounts and read them in the same inbox. Outlook does not work yet.',
  },
  {
    q: 'Do I have to move my email?',
    a: 'No. Your mail stays in Gmail and Todus works with a synced copy. What you archive, label or send in Todus shows up in Gmail too.',
  },
  {
    q: 'Do I have to use the assistant?',
    a: 'No. Email, calendar and tasks work fine without it.',
  },
  {
    q: 'Where can I use it?',
    a: (
      <>
        In the browser, on iPhone and on Mac. The iPhone and Mac apps are still being tested.{' '}
        <SiteLink to="/apps" className={TEXT_LINK}>
          See the apps
        </SiteLink>
        .
      </>
    ),
  },
];

export const PRIVACY_QUESTIONS: Question[] = [
  {
    q: 'Who can read my email?',
    a: (
      <>
        You. We do not sell your data or use it for ads, and nobody at Todus reads your Google data
        unless you ask for help with it, or security or the law requires it. The details are in the{' '}
        <SiteLink to="/privacy" className={TEXT_LINK}>
          privacy policy
        </SiteLink>
        .
      </>
    ),
  },
  {
    q: 'What is sent to an AI provider?',
    a: 'When you use an AI feature, the email or text it needs is sent to the model that does the work. You can pick the model for the chat, and the Mac app can run one on the Mac itself. Emails you send are also read by a model, so that drafts can sound like you.',
  },
  {
    q: 'Can I leave?',
    a: 'Yes. You can disconnect an account or delete everything from settings, whenever you like. Your mail is still in Gmail.',
  },
  {
    q: 'Is the code really open?',
    a: (
      <>
        Yes, all of it is{' '}
        <SiteLink to={REPO} className={TEXT_LINK}>
          on GitHub
        </SiteLink>
        . You may read it, run it and change it for your own use. Ask us first if you want to use it
        in a business.
      </>
    ),
  },
];

function Row({ q, a }: Question) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="border-(--site-line) border-b">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="group flex w-full cursor-pointer items-center justify-between gap-6 py-5 text-left text-base font-medium sm:text-lg"
        >
          {q}
          <span
            aria-hidden
            className={cn(
              'text-(--site-faint) group-hover:text-(--site-ink) relative size-4 shrink-0 transition-[transform,color] duration-[560ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
              open && 'rotate-90',
            )}
          >
            <span
              className="absolute left-0 top-1/2 h-[1.5px] w-full -translate-y-1/2 rounded-full bg-current transition-opacity duration-[240ms]"
              style={{ opacity: open ? 0 : 1 }}
            />
            <span className="absolute left-1/2 top-0 h-full w-[1.5px] -translate-x-1/2 rounded-full bg-current" />
          </span>
        </button>
      </h3>
      <div id={id} className="site-fold" data-open={open}>
        <div>
          <p className="text-(--site-soft) max-w-[620px] text-pretty pb-6 text-base leading-relaxed">
            {a}
          </p>
        </div>
      </div>
    </div>
  );
}

export function Faq({ questions }: { questions: Question[] }) {
  return (
    <div className="border-(--site-line) border-t">
      {questions.map((item) => (
        <Row key={item.q} {...item} />
      ))}
    </div>
  );
}
