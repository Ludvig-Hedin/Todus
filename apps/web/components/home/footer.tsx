import { REPO, SiteLink } from '@/components/marketing/link';
import { TodusLogo } from '@/components/ui/todus-logo';
import { APP_NAME } from '@/lib/branding';

const COLUMNS = [
  {
    title: 'Product',
    links: [
      { label: 'Features', to: '/features' },
      { label: 'Apps', to: '/apps' },
      { label: 'Open source', to: '/open-source' },
      { label: 'FAQ', to: '/faq' },
    ],
  },
  {
    title: 'Todus',
    links: [
      { label: 'About', to: '/about' },
      { label: 'Ask for an invite', to: '/contact' },
      { label: 'GitHub', to: REPO },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy', to: '/privacy' },
      { label: 'Terms', to: '/terms' },
    ],
  },
];

/** Footer for all public pages. */
export default function SiteFooter() {
  return (
    <footer className="mx-auto w-full max-w-[1280px] px-4 pb-10 pt-20 sm:px-8 sm:pt-28">
      <div className="border-(--site-line) grid gap-12 border-t pt-12 md:grid-cols-[1fr_auto] md:gap-16">
        <div>
          <TodusLogo height={24} />
          <p className="text-(--site-soft) mt-5 max-w-[300px] text-pretty text-sm leading-relaxed">
            Email, calendar and tasks in one calm place. Under construction and in private beta.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-12 gap-y-10 sm:grid-cols-3 sm:gap-x-20">
          {COLUMNS.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <p className="text-sm font-medium">{column.title}</p>
              <ul className="mt-3">
                {column.links.map((link) => (
                  <li key={link.to}>
                    <SiteLink
                      to={link.to}
                      className="text-(--site-soft) hover:text-(--site-ink) inline-block cursor-pointer py-1.5 text-sm transition-colors"
                    >
                      {link.label}
                    </SiteLink>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      {/* The year is written at build time, so it may differ from the visitor's. */}
      <p
        suppressHydrationWarning
        className="text-(--site-soft) mt-16 text-sm"
      >{`© ${new Date().getFullYear()} ${APP_NAME}. Made in Stockholm.`}</p>
    </footer>
  );
}
