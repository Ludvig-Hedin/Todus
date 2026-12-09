import { SiteNavigation } from '@/components/navigation';
import SiteFooter from '@/components/home/footer';

export const GITHUB_URL = 'https://github.com/Ludvig-Hedin/Todus';

/**
 * Public homepage while Todus is under construction.
 *
 * Private beta, invite only, open source. Kept deliberately small: no product
 * claims, no screenshots, no people. Search engines are told not to index the
 * site (see root meta, the _headers plugin in vite.config.ts and public/robots.txt).
 */
export default function Landing() {
  return (
    <div className="flex min-h-dvh w-full min-w-0 flex-1 flex-col bg-[#fbfbfa] text-[#2c2b28] dark:bg-[#1c1c1e] dark:text-[#f2f2f0]">
      <SiteNavigation />

      <main className="flex flex-1 items-center justify-center px-4 py-24 sm:py-32">
        <div className="mx-auto flex max-w-[720px] flex-col items-center text-center">
          <h1 className="text-balance text-[40px] font-medium leading-[1.08] tracking-[-0.03em] sm:text-[64px]">
            Email, calendar and tasks
            <br />
            <span className="text-[#2c2b28]/55 dark:text-white/50">in one calm place</span>
          </h1>

          <p className="mt-6 max-w-[520px] text-base leading-relaxed tracking-[-0.015em] text-[#2c2b28]/70 sm:text-lg dark:text-white/65">
            Todus is under construction. We are in a private beta, and you can only join with an
            invite for now. The code is open source.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href="/login"
              className="inline-flex h-9 items-center rounded-full bg-[#2c2b28] px-4 text-sm font-medium text-white transition-opacity hover:opacity-85 dark:bg-white dark:text-[#1c1c1e]"
            >
              Sign in
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center rounded-full border border-[#2c2b28]/15 bg-white px-4 text-sm font-medium text-[#2c2b28] transition-colors hover:bg-[#2c2b28]/[0.04] dark:border-white/15 dark:bg-transparent dark:text-white dark:hover:bg-white/[0.06]"
            >
              View the code
            </a>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
