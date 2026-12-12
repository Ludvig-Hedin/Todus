import {
  Closing,
  Container,
  PageHero,
  Reveal,
  Section,
  SectionTitle,
  SitePage,
} from '@/components/marketing/site';
import { Photo } from '@/components/marketing/screen';
import { pageMeta } from '@/lib/site-config';

export const meta = () =>
  pageMeta(
    'About',
    'Todus is a small, independent project from Stockholm that puts email, calendar and tasks in one calm app.',
    '/about',
  );

const BELIEFS: [string, string][] = [
  [
    'Calm first',
    'An app you open forty times a day should not shout at you. We take things away until it feels quiet.',
  ],
  [
    'Short beats clever',
    'A good tool gets you out of it quickly. We count the clicks and try to lose one.',
  ],
  [
    'AI as a helper',
    'The assistant does the dull parts when you ask. The rest of the app works fine without it.',
  ],
  [
    'Nothing hidden',
    'The code is public. If you wonder what happens to your mail, you can look it up.',
  ],
];

export default function About() {
  return (
    <SitePage>
      <PageHero
        first="A small app project"
        second="from Stockholm"
        text="Todus is independent and made by very few people. We build the app we want to open in the morning."
      />

      <Container className="pt-12 sm:pt-16">
        <Photo name="calendar" className="aspect-[4/5] sm:aspect-[5/2]" />
      </Container>

      <Section>
        <div className="grid gap-8 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <SectionTitle title="Why we make it" />
          <Reveal className="max-w-[620px] space-y-6 text-pretty text-lg leading-relaxed sm:text-xl sm:leading-[1.6]">
            <p>
              An email asks if you are free on Thursday. You open the calendar to look, then the
              task list to remember what you promised, and then you have to find the email again.
            </p>
            <p>
              Three apps for one answer. We thought it should be one, so we started to build it.
            </p>
            <p className="text-(--site-soft)">
              Todus is not finished. It is in private beta, we change it all the time, and we invite
              people slowly so that we have time to listen to them.
            </p>
          </Reveal>
        </div>
      </Section>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <SectionTitle title="What we care about" />
          <Reveal>
            <dl>
              {BELIEFS.map(([title, text]) => (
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

      <Closing />
    </SitePage>
  );
}
