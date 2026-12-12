import { buttonClass, SiteLink } from '@/components/marketing/link';
import { TodusLogo } from '@/components/ui/todus-logo';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '@/lib/auth-client';
import { useLocation } from 'react-router';
import { cn } from '@/lib/utils';

export const SITE_LINKS = [
  { label: 'Features', to: '/features' },
  { label: 'Apps', to: '/apps' },
  { label: 'Open source', to: '/open-source' },
  { label: 'About', to: '/about' },
  { label: 'FAQ', to: '/faq' },
];

/** Top bar for the public pages. Todus is invite only, so it offers an invite, not a sign-up. */
export function SiteNavigation() {
  const { data: session } = useSession();
  // Cloudflare serves the pages with a slash at the end (`/faq/`).
  const pathname = useLocation().pathname.replace(/\/+$/, '') || '/';
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    };
    const wide = window.matchMedia('(min-width: 1024px)');
    const onWide = () => wide.matches && setOpen(false);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    // The page behind the open menu should not be reachable with the keyboard.
    const behind = document.querySelectorAll<HTMLElement>('.site > main, .site > footer');
    behind.forEach((el) => (el.inert = true));
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWide);
    return () => {
      document.body.style.overflow = overflow;
      behind.forEach((el) => (el.inert = false));
      window.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWide);
    };
  }, [open]);

  return (
    <header className="bg-(--site-bg) sticky top-0 z-50 w-full">
      <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between gap-6 px-4 sm:px-8">
        <div className="flex items-center gap-8">
          <SiteLink to="/" className="inline-flex cursor-pointer items-center py-2">
            <TodusLogo height={22} />
          </SiteLink>
          <nav aria-label="Main" className="hidden items-center gap-6 lg:flex">
            {SITE_LINKS.map((link) => (
              <SiteLink
                key={link.to}
                to={link.to}
                aria-current={pathname === link.to ? 'page' : undefined}
                className={cn(
                  'hover:text-(--site-ink) cursor-pointer py-2 text-sm transition-colors',
                  pathname === link.to ? 'text-(--site-ink)' : 'text-(--site-soft)',
                )}
              >
                {link.label}
              </SiteLink>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-1 sm:gap-2">
          {session ? (
            <a href="/mail" className={cn(buttonClass(), 'h-9 px-4')}>
              Open Todus
            </a>
          ) : (
            <>
              <a
                href="/login"
                className="text-(--site-soft) hover:text-(--site-ink) hidden h-9 cursor-pointer items-center rounded-full px-3 text-sm transition-colors sm:inline-flex"
              >
                Sign in
              </a>
              <SiteLink to="/contact" className={cn(buttonClass(), 'h-9 px-4')}>
                Ask for an invite
              </SiteLink>
            </>
          )}
          <button
            ref={toggle}
            type="button"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="site-menu"
            onClick={() => setOpen(!open)}
            className="relative -mr-2.5 inline-flex size-11 cursor-pointer items-center justify-center rounded-full lg:hidden"
          >
            {[-1, 1].map((side) => (
              <span
                key={side}
                className="absolute h-[1.5px] w-[18px] rounded-full bg-current transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{
                  transform: open ? `rotate(${side * 45}deg)` : `translateY(${side * 3.5}px)`,
                }}
              />
            ))}
          </button>
        </div>
      </div>

      <div
        id="site-menu"
        inert={!open}
        className={cn(
          'bg-(--site-bg) absolute inset-x-0 top-full h-[calc(100dvh-4rem)] overflow-y-auto px-4 pb-8 pt-4 transition-[opacity,transform,visibility] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] sm:px-8 lg:hidden',
          open ? 'visible translate-y-0 opacity-100' : 'invisible -translate-y-3 opacity-0',
        )}
      >
        <nav aria-label="Menu" className="flex flex-col">
          {SITE_LINKS.map((link) => (
            <SiteLink
              key={link.to}
              to={link.to}
              onClick={() => setOpen(false)}
              aria-current={pathname === link.to ? 'page' : undefined}
              className="border-(--site-line) cursor-pointer border-b py-4 text-2xl font-medium tracking-[-0.02em]"
            >
              {link.label}
            </SiteLink>
          ))}
          {!session && (
            <a
              href="/login"
              className="border-(--site-line) cursor-pointer border-b py-4 text-2xl font-medium tracking-[-0.02em]"
            >
              Sign in
            </a>
          )}
        </nav>
      </div>
    </header>
  );
}

/** Kept for older imports; same bar. */
export const Navigation = SiteNavigation;
