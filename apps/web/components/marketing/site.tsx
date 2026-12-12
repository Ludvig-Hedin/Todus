import { useEffect, useRef, type ReactNode } from 'react';
import { SiteNavigation } from '@/components/navigation';
import SiteFooter from '@/components/home/footer';
import { ButtonLink } from './link';
import { cn } from '@/lib/utils';
import { Photo } from './screen';
import './site.css';

/** Frame around every public page: bar, content, footer. */
export function SitePage({ children }: { children: ReactNode }) {
  return (
    <div className="site flex min-h-dvh w-full min-w-0 flex-col overflow-x-clip">
      <a
        href="#content"
        className="bg-(--site-button) text-(--site-button-ink) fixed left-4 top-3.5 z-[60] -translate-y-20 rounded-full px-4 py-2 text-sm font-medium focus:translate-y-0"
      >
        Skip to content
      </a>
      <SiteNavigation />
      <main id="content" tabIndex={-1} className="flex-1 !outline-none">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}

export function Container({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto w-full max-w-[1280px] px-4 sm:px-8', className)}>{children}</div>
  );
}

export function Section({
  children,
  className,
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn('scroll-mt-20 pt-20 sm:pt-28 lg:pt-36', className)}>
      <Container>{children}</Container>
    </section>
  );
}

export function SectionTitle({
  title,
  text,
  className,
}: {
  title: ReactNode;
  text?: ReactNode;
  className?: string;
}) {
  return (
    <Reveal className={cn('max-w-[640px]', className)}>
      <h2 className="text-balance text-[30px] font-medium leading-[1.12] tracking-[-0.028em] sm:text-[44px]">
        {title}
      </h2>
      {text && (
        <p className="text-(--site-soft) mt-4 max-w-[540px] text-pretty text-base leading-relaxed sm:text-lg">
          {text}
        </p>
      )}
    </Reveal>
  );
}

/** Centred opening of a page, two lines with the second one quieter. */
export function PageHero({
  first,
  second,
  text,
  children,
}: {
  first: string;
  second: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <Container className="flex flex-col items-center pt-16 text-center sm:pt-24">
      <h1 className="text-balance text-[38px] font-medium leading-[1.08] tracking-[-0.032em] sm:text-[48px] md:text-[56px] lg:text-[64px]">
        {first} <br />
        <span className="text-(--site-faint)">{second}</span>
      </h1>
      <p className="text-(--site-soft) mt-6 max-w-[540px] text-pretty text-base leading-relaxed sm:text-lg">
        {text}
      </p>
      {children && (
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">{children}</div>
      )}
    </Container>
  );
}

/**
 * Lets a block rise the first time it is scrolled to. It starts visible, so the
 * page reads fine before (or without) JavaScript; only what is still below the
 * screen when the page has loaded is hidden first.
 */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || el.getBoundingClientRect().top < window.innerHeight) return;
    el.dataset.seen = 'no';
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        el.dataset.seen = 'yes';
        observer.disconnect();
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className={cn('site-reveal', className)}>
      {children}
    </div>
  );
}

/** Last block of every page. `next` is the quieter button, so a page never links to itself. */
export function Closing({
  next = { to: '/features', label: 'See what it does' },
}: {
  next?: { to: string; label: string };
}) {
  return (
    <Section>
      <Reveal>
        <Photo
          name="closing"
          className="flex min-h-[420px] flex-col items-center justify-center px-6 py-20 text-center text-white sm:min-h-[520px]"
        >
          <h2 className="text-balance text-[32px] font-medium leading-[1.1] tracking-[-0.03em] sm:text-[52px]">
            One place for the whole day
          </h2>
          <p className="mt-4 max-w-[460px] text-pretty text-base leading-relaxed text-white/80 sm:text-lg">
            Todus is in private beta while we build it. Ask for an invite and tell us how you work.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <ButtonLink to="/contact" look="onPhoto">
              Ask for an invite
            </ButtonLink>
            <ButtonLink to={next.to} look="onPhotoQuiet">
              {next.label}
            </ButtonLink>
          </div>
        </Photo>
      </Reveal>
    </Section>
  );
}
