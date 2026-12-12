import {
  Closing,
  PageHero,
  Reveal,
  Section,
  SectionTitle,
  SitePage,
} from '@/components/marketing/site';
import {
  BETA_QUESTIONS,
  Faq,
  PRIVACY_QUESTIONS,
  PRODUCT_QUESTIONS,
} from '@/components/marketing/faq';
import { pageMeta } from '@/lib/site-config';

export const meta = () =>
  pageMeta(
    'FAQ',
    'Answers about the Todus private beta, invites, which email accounts work and what happens to your data.',
    '/faq',
  );

const GROUPS = [
  { title: 'The private beta', questions: BETA_QUESTIONS },
  { title: 'Using Todus', questions: PRODUCT_QUESTIONS },
  { title: 'Privacy and code', questions: PRIVACY_QUESTIONS },
];

export default function FaqPage() {
  return (
    <SitePage>
      <PageHero
        first="Questions,"
        second="and short answers"
        text="Something missing? Write to us with the invite form and we will add it here."
      />
      {GROUPS.map((group) => (
        <Section key={group.title}>
          <div className="grid gap-8 lg:grid-cols-[2fr_3fr] lg:gap-20">
            <SectionTitle title={group.title} />
            <Reveal>
              <Faq questions={group.questions} />
            </Reveal>
          </div>
        </Section>
      ))}
      <Closing />
    </SitePage>
  );
}
