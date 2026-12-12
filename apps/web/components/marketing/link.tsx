import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';

export const REPO = 'https://github.com/Ludvig-Hedin/Todus';

const BUTTON = {
  dark: 'bg-(--site-button) text-(--site-button-ink) hover:opacity-85',
  light:
    'border border-(--site-line) bg-(--site-paper) text-(--site-ink) hover:border-(--site-faint)',
  onPhoto: 'bg-white text-[#2c2b28] hover:bg-white/88',
  onPhotoQuiet: 'border border-white/35 text-white hover:bg-white/10',
};

export function buttonClass(look: keyof typeof BUTTON = 'dark') {
  return cn(
    'inline-flex h-11 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-5 text-sm font-medium transition-[opacity,background-color,border-color] duration-150 sm:h-9 sm:px-4',
    BUTTON[look],
  );
}

/** Link that stays in the app for our own pages and opens a new tab for others. */
export function SiteLink({
  to,
  children,
  className,
  ...rest
}: {
  to: string;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  'aria-current'?: 'page';
}) {
  if (/^https?:/.test(to))
    return (
      <a href={to} target="_blank" rel="noreferrer" className={className} {...rest}>
        {children}
      </a>
    );
  return (
    <Link to={to} className={className} {...rest}>
      {children}
    </Link>
  );
}

export function ButtonLink({
  to,
  look,
  children,
  className,
}: {
  to: string;
  look?: keyof typeof BUTTON;
  children: ReactNode;
  className?: string;
}) {
  return (
    <SiteLink to={to} className={cn(buttonClass(look), className)}>
      {children}
    </SiteLink>
  );
}

export const TEXT_LINK =
  'cursor-pointer text-(--site-ink) underline decoration-(--site-line) decoration-1 underline-offset-4 transition-colors hover:decoration-(--site-ink)';
