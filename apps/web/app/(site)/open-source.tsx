import {
  Closing,
  Container,
  PageHero,
  Reveal,
  Section,
  SectionTitle,
  SitePage,
} from '@/components/marketing/site';
import { ButtonLink, REPO } from '@/components/marketing/link';
import { Photo } from '@/components/marketing/screen';
import { pageMeta } from '@/lib/site-config';

export const meta = () =>
  pageMeta(
    'Open source',
    'All the code behind Todus is on GitHub. Read it, run it yourself and tell us what to fix.',
    '/open-source',
  );

const COMMANDS = [
  'git clone https://github.com/Ludvig-Hedin/Todus.git',
  'cd Todus',
  'bun install',
  'bun docker:db:up',
  'bun nizzy env && bun nizzy sync',
  'bun db:push',
  'bun dev',
];

const REASONS: [string, string][] = [
  [
    'You can check it',
    'Todus reads your mail. With the code in the open you can see what it does with it, line by line.',
  ],
  [
    'You can run it',
    'Set up your own copy, with your own keys and your own database. Then your mail never touches our servers.',
  ],
  [
    'You can change it',
    'Fix what bothers you, for your own use. If it would help others, tell us on GitHub.',
  ],
];

const PARTS: [string, string][] = [
  ['Web app', 'React and Tailwind'],
  ['iPhone and Mac apps', 'Swift and SwiftUI'],
  ['Server', 'Cloudflare Workers'],
  ['Database', 'PostgreSQL'],
];

export default function OpenSource() {
  return (
    <SitePage>
      <PageHero
        first="All the code,"
        second="out in the open"
        text="The web app, the iPhone app, the Mac app and the server are in one public place on GitHub."
      >
        <ButtonLink to={REPO}>View the code</ButtonLink>
        <ButtonLink to={`${REPO}/blob/main/SELF_HOSTING.md`} look="light">
          Read the setup guide
        </ButtonLink>
      </PageHero>

      <Container className="pt-12 sm:pt-16">
        <Photo name="assistant" className="flex justify-center px-4 py-10 sm:px-10 sm:py-20">
          <div className="w-full max-w-[720px] rounded-[16px] bg-[#1b1b1d] px-5 py-6 text-left text-[#ecebe7] ring-1 ring-white/10 sm:px-8 sm:py-8">
            <p className="text-sm text-white/65">Run Todus on your own computer</p>
            <pre className="mt-4 whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.9] sm:text-sm sm:leading-[1.95]">
              <code>{COMMANDS.join('\n')}</code>
            </pre>
          </div>
        </Photo>
      </Container>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <SectionTitle title="Why we show it" />
          <Reveal>
            <dl>
              {REASONS.map(([title, text]) => (
                <div key={title} className="border-(--site-line) border-t pb-9 pt-5">
                  <dt className="text-lg font-medium tracking-[-0.015em] sm:text-xl">{title}</dt>
                  <dd className="text-(--site-soft) mt-2 max-w-[560px] text-pretty text-base leading-relaxed sm:text-lg">
                    {text}
                  </dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </div>
      </Section>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <SectionTitle title="What it is built with" />
          <Reveal>
            <dl>
              {PARTS.map(([title, text]) => (
                <div
                  key={title}
                  className="border-(--site-line) flex flex-wrap justify-between gap-x-8 gap-y-1 border-t py-5 text-base sm:text-lg"
                >
                  <dt className="font-medium">{title}</dt>
                  <dd className="text-(--site-soft)">{text}</dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </div>
      </Section>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <SectionTitle title="What you may do with it" />
          <Reveal className="text-(--site-soft) max-w-[600px] space-y-5 text-pretty text-base leading-relaxed sm:text-lg">
            <p>
              Read the code, run it and change it for your own personal use. To use it in a
              business, or to run it for other people, ask us first.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <ButtonLink to={`${REPO}/blob/main/LICENSE`} look="light">
                Read the license
              </ButtonLink>
              <ButtonLink to={`${REPO}/issues`} look="light">
                Report a problem
              </ButtonLink>
            </div>
          </Reveal>
        </div>
      </Section>

      <Closing />
    </SitePage>
  );
}
