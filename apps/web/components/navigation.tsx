import { TodusLogo } from '@/components/ui/todus-logo';
import { useSession } from '@/lib/auth-client';

const GITHUB_URL = 'https://github.com/Ludvig-Hedin/Todus';

/**
 * Top bar for the public pages (home, privacy, terms).
 * Todus is invite only right now, so there is no "Get started" button.
 */
export function SiteNavigation() {
  const { data: session } = useSession();

  return (
    <header className="sticky top-0 z-50 w-full border-b border-[#2c2b28]/[0.06] bg-[#fbfbfa] dark:border-white/[0.06] dark:bg-[#1c1c1e]">
      <div className="mx-auto flex h-16 w-full max-w-[1024px] items-center justify-between px-4 sm:px-6">
        <a href="/" aria-label="Todus home" className="inline-flex items-center py-2">
          <TodusLogo height={22} className="text-[#2c2b28] dark:text-white" />
        </a>

        <nav className="flex items-center gap-2">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center rounded-full px-3 text-sm text-[#2c2b28]/65 transition-colors hover:text-[#2c2b28] dark:text-white/60 dark:hover:text-white"
          >
            GitHub
          </a>
          <a
            href={session ? '/mail' : '/login'}
            className="inline-flex h-9 items-center rounded-full bg-[#2c2b28] px-4 text-sm font-medium text-white transition-opacity hover:opacity-85 dark:bg-white dark:text-[#1c1c1e]"
          >
            {session ? 'Open Todus' : 'Sign in'}
          </a>
        </nav>
      </div>
    </header>
  );
}

/** Kept for older imports; same bar. */
export const Navigation = SiteNavigation;
