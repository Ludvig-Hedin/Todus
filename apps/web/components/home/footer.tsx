import { APP_NAME } from '@/lib/branding';

const LINKS = [
  { label: 'Privacy', href: '/privacy' },
  { label: 'Terms', href: '/terms' },
  { label: 'GitHub', href: 'https://github.com/Ludvig-Hedin/Todus', external: true },
];

/** Footer for the public pages (home, privacy, terms). */
export default function SiteFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-[#2c2b28]/[0.06] bg-[#fbfbfa] dark:border-white/[0.06] dark:bg-[#1c1c1e]">
      <div className="mx-auto flex w-full max-w-[1024px] flex-col-reverse items-center justify-between gap-4 px-4 py-8 text-sm sm:flex-row sm:px-6">
        <p className="text-[#2c2b28]/65 dark:text-white/60">{`© ${year} ${APP_NAME}`}</p>
        <nav className="flex items-center gap-5">
          {LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              {...(link.external ? { target: '_blank', rel: 'noreferrer' } : {})}
              className="text-[#2c2b28]/75 transition-colors hover:text-[#2c2b28] dark:text-white/70 dark:hover:text-white"
            >
              {link.label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
