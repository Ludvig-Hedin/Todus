import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { createSectionId, cn } from '@/lib/utils';
import { Container, SitePage } from './site';
import type { ReactNode } from 'react';
import { Link2 } from 'lucide-react';

/** Privacy policy and terms: one headline, then a title and its text per row. */
export function LegalPage({
  title,
  updated,
  sections,
}: {
  title: string;
  updated: string;
  sections: { title: string; content: ReactNode }[];
}) {
  const { copiedValue, copyToClipboard } = useCopyToClipboard();

  return (
    <SitePage>
      <Container className="pt-14 sm:pt-20">
        <h1 className="text-balance text-[38px] font-medium leading-[1.08] tracking-[-0.032em] sm:text-[56px]">
          {title}
        </h1>
        <p className="text-(--site-soft) mt-4 text-base">{`Last updated ${updated}`}</p>

        <div className="mt-12 sm:mt-16">
          {sections.map((section) => {
            const id = createSectionId(section.title);
            return (
              <section
                key={section.title}
                id={id}
                className="border-(--site-line) grid scroll-mt-20 gap-x-20 gap-y-4 border-t py-8 sm:py-10 lg:grid-cols-[2fr_3fr]"
              >
                <div>
                  <h2 className="inline text-xl font-medium tracking-[-0.02em] sm:text-2xl">
                    {section.title}
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard(
                        `${window.location.origin}${window.location.pathname}#${id}`,
                        id,
                      )
                    }
                    className="text-(--site-faint) hover:text-(--site-ink) -my-2 cursor-pointer whitespace-nowrap p-3 align-[-4px] transition-colors"
                    aria-label={
                      copiedValue === id ? 'Link copied' : `Copy link to ${section.title}`
                    }
                  >
                    <Link2
                      className={cn(
                        'size-4',
                        copiedValue === id && 'text-green-600 dark:text-green-400',
                      )}
                    />
                  </button>
                </div>
                <div className="text-(--site-soft) [&_a]:text-(--site-ink) [&_a]:decoration-(--site-line) hover:[&_a]:decoration-(--site-ink) [&_p]:text-(--site-soft) max-w-[640px] text-pretty text-base leading-relaxed [&_a]:underline [&_a]:underline-offset-4 [&_a]:transition-colors">
                  {section.content}
                </div>
              </section>
            );
          })}
        </div>
      </Container>
    </SitePage>
  );
}
