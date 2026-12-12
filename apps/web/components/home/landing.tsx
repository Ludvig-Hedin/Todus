import {
  Closing,
  Container,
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
import { ButtonLink, REPO, SiteLink, TEXT_LINK } from '@/components/marketing/link';
import { FeatureRow, type Feature } from '@/components/marketing/feature-row';
import type { PhotoName, ScreenName } from '@/components/marketing/images';
import { Phone, Photo, Shot } from '@/components/marketing/screen';
import { Showcase } from '@/components/marketing/showcase';

const STEPS: {
  title: string;
  text: string;
  photo: PhotoName;
  shot: ScreenName;
  alt: string;
}[] = [
  {
    title: 'See what it wants',
    text: 'Open an email and Todus picks out the things the sender asks you to do.',
    photo: 'email',
    shot: 'cut-actions',
    alt: 'Two things to do, found in an email',
  },
  {
    title: 'Turn it into something',
    text: 'Make them tasks or put them in the calendar, without typing the email all over again.',
    photo: 'tasks',
    shot: 'cut-task',
    alt: 'Two tasks made from emails',
  },
  {
    title: 'Answer and move on',
    text: 'Ask for a reply and get a draft in your own tone. Change it, send it, archive the rest.',
    photo: 'assistant',
    shot: 'cut-reply',
    alt: 'A drafted reply from the assistant',
  },
];

const FEATURES: Feature[] = [
  {
    id: 'email',
    title: 'An inbox you can finish',
    text: 'Todus works with your Gmail. Connect every account you have and read them in one list.',
    points: [
      'Snooze what can wait and it comes back when you need it',
      'Schedule an email for later, or turn on undo send',
      'Group the inbox by person instead of by subject',
    ],
    photo: 'email',
    wide: 'inbox',
    phone: 'phone-inbox',
    box: { x: 222, y: 0, width: 860, of: 1440 },
    alt: 'The Todus inbox with an email open',
  },
  {
    id: 'calendar',
    title: 'Your week, next to your mail',
    text: 'Your Google calendars are one click from the email that asks when you are free.',
    points: [
      'See a day, a week, a month, a year or a plain list',
      'Invite guests and answer invitations',
      'Drop your free times straight into a reply',
    ],
    photo: 'calendar',
    wide: 'calendar',
    phone: 'phone-calendar',
    box: { x: 508, y: 0, width: 660, of: 1280 },
    alt: 'A week in the Todus calendar',
  },
  {
    id: 'tasks',
    title: 'Tasks without the retyping',
    text: 'Make a task straight from an email. On iPhone, one tap takes you back to it.',
    points: [
      'Write “call Nadia on Friday” and the date is set for you',
      'Switch between a list, a board, a table and dates',
      'Sort it all in folders, or let Todus suggest some',
    ],
    photo: 'tasks',
    wide: 'tasks',
    phone: 'phone-tasks',
    box: { x: 226, y: 0, width: 700, of: 1280 },
    alt: 'A board of tasks in Todus',
  },
  {
    id: 'assistant',
    title: 'Ask, instead of searching',
    text: 'The assistant knows your mail, your calendar and your tasks, so it can answer questions about your own day.',
    points: [
      'Ask who is waiting for you, or what was decided last week',
      'Have a reply drafted in the tone you picked',
      'Save a conversation next to the project it is about',
    ],
    photo: 'assistant',
    wide: 'chat',
    phone: 'phone-chat',
    box: { x: 452, y: 0, width: 780, of: 1280 },
    alt: 'A conversation with the Todus assistant',
  },
];

const MORE: [string, string][] = [
  ['Voice', 'Say a task out loud on your iPhone and it lands in your list.'],
  ['Docs', 'Write notes and plans without opening another app.'],
  ['Search', 'Find emails, tasks, events, docs and people from the same box.'],
  ['Shortcuts', 'Reply, archive and move around without the mouse.'],
  ['Templates', 'Save the replies you send often, and your signatures.'],
  ['Choose your AI', 'Pick the model that answers you. The Mac app can run one on the Mac itself.'],
];

const QUESTIONS = [
  ...BETA_QUESTIONS.slice(0, 2),
  ...PRODUCT_QUESTIONS.slice(0, 3),
  ...PRIVACY_QUESTIONS.slice(0, 1),
];

/**
 * Public homepage. Todus is under construction, in private beta and invite
 * only, and the page says so. Every screen is the real app with invented
 * content (scripts/marketing-screens). Search engines are told not to index
 * the site (see root meta, the _headers plugin in vite.config.ts and robots.txt).
 */
export default function Landing() {
  return (
    <SitePage>
      <Container className="flex flex-col items-center pt-14 text-center sm:pt-20">
        <h1 className="text-balance text-[38px] font-medium leading-[1.08] tracking-[-0.032em] sm:text-[48px] md:text-[56px] lg:text-[64px]">
          Email, calendar and tasks <br />
          <span className="text-(--site-faint)">in one calm place</span>
        </h1>
        <p className="text-(--site-soft) mt-6 max-w-[540px] text-pretty text-base leading-relaxed sm:text-lg">
          Todus keeps your whole day in one app, with an assistant that helps you answer, plan and
          remember.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <ButtonLink to="/contact">Ask for an invite</ButtonLink>
          <ButtonLink to={REPO} look="light">
            View the code
          </ButtonLink>
        </div>
        <p className="text-(--site-soft) mt-5 max-w-[320px] text-pretty text-sm leading-relaxed sm:max-w-none">
          Todus is under construction and in private beta. You need an invite to join.
        </p>
      </Container>

      <Container className="pt-12 sm:pt-16">
        <Showcase />
      </Container>

      <Section>
        <SectionTitle
          title="One email, start to finish"
          text="Most emails want something from you. Here is what happens to one in Todus."
        />
        <ol className="mt-10 grid gap-12 sm:mt-14 sm:gap-8 lg:grid-cols-3 lg:gap-6">
          {STEPS.map((step, i) => (
            <li key={step.title}>
              <Reveal className="sm:grid sm:grid-cols-2 sm:items-center sm:gap-8 lg:block">
                <Photo
                  name={step.photo}
                  className="flex aspect-[4/3] items-center justify-center px-6 lg:aspect-square xl:aspect-[4/3]"
                >
                  <div
                    className="w-full max-w-[320px] overflow-hidden ring-1 ring-black/[0.07] dark:ring-white/10"
                    style={{ borderRadius: step.shot === 'cut-reply' ? 25 : 18 }}
                  >
                    <Shot name={step.shot} alt={step.alt} className="h-auto w-full" />
                  </div>
                </Photo>
                <div className="mt-5 flex gap-4 sm:mt-0 lg:mt-5">
                  <span className="text-(--site-faint) pt-px text-base tabular-nums">{`0${i + 1}`}</span>
                  <div>
                    <h3 className="text-lg font-medium tracking-[-0.015em]">{step.title}</h3>
                    <p className="text-(--site-soft) mt-1.5 max-w-[380px] text-pretty text-base leading-relaxed">
                      {step.text}
                    </p>
                  </div>
                </div>
              </Reveal>
            </li>
          ))}
        </ol>
      </Section>

      <Section>
        <SectionTitle
          title="Four tools that know about each other"
          text="Each part works on its own. Together they share the same mail, dates and people."
        />
        <div className="mt-12 space-y-20 sm:mt-16 sm:space-y-28">
          {FEATURES.map((feature, i) => (
            <FeatureRow key={feature.id} feature={feature} flip={i % 2 === 1} />
          ))}
        </div>
      </Section>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <div>
            <SectionTitle title="And the rest of the workday" />
            <p className="mt-5">
              <SiteLink to="/features" className={TEXT_LINK}>
                See all features
              </SiteLink>
            </p>
          </div>
          <Reveal>
            <dl className="grid sm:grid-cols-2 sm:gap-x-10">
              {MORE.map(([title, text]) => (
                <div key={title} className="border-(--site-line) border-t pb-8 pt-4">
                  <dt className="text-base font-medium">{title}</dt>
                  <dd className="text-(--site-soft) mt-1 text-pretty text-base leading-relaxed">
                    {text}
                  </dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </div>
      </Section>

      <Section>
        <Reveal>
          <Photo
            name="phone"
            className="grid items-center gap-12 px-6 pt-14 sm:px-12 lg:grid-cols-2 lg:gap-8 lg:px-20 lg:pt-0"
          >
            <div className="text-[#22302a] lg:order-2 lg:py-28 dark:text-white">
              <h2 className="max-w-[460px] text-balance text-[30px] font-medium leading-[1.12] tracking-[-0.028em] sm:text-[44px]">
                The same day on your phone
              </h2>
              <p className="mt-4 max-w-[420px] text-pretty text-base leading-relaxed opacity-80 sm:text-lg">
                Todus is built as a real iPhone app and a real Mac app, next to the one in your
                browser. The two are still being tested.
              </p>
              <div className="mt-8">
                <ButtonLink to="/apps" look="onPhoto">
                  See the apps
                </ButtonLink>
              </div>
            </div>
            <div className="flex h-[420px] w-full justify-center gap-5 overflow-hidden sm:h-[560px] lg:h-[580px] lg:justify-start lg:pt-20">
              <Phone
                name="ios-inbox"
                alt="The inbox in Todus for iPhone"
                className="h-max w-[250px] shrink-0 lg:w-[calc(50%-10px)] lg:max-w-[255px]"
              />
              <Phone
                name="ios-tasks"
                alt="Tasks in Todus for iPhone"
                className="mt-16 hidden h-max w-[250px] shrink-0 sm:block lg:w-[calc(50%-10px)] lg:max-w-[255px]"
              />
            </div>
          </Photo>
        </Reveal>
      </Section>

      <Section>
        <div className="grid gap-8 lg:grid-cols-2 lg:items-end lg:gap-20">
          <SectionTitle
            title="Open source, free for personal use"
            text="An app that reads your email should be possible to check. The code for the web app, the iPhone app, the Mac app and the server is on GitHub."
          />
          <Reveal className="flex flex-wrap gap-3 lg:justify-end">
            <ButtonLink to={REPO} look="light">
              View the code
            </ButtonLink>
            <ButtonLink to="/open-source" look="light">
              What you may do with it
            </ButtonLink>
          </Reveal>
        </div>
      </Section>

      <Section>
        <div className="grid gap-10 lg:grid-cols-[2fr_3fr] lg:gap-20">
          <div>
            <SectionTitle title="Good to know" />
            <p className="mt-5">
              <SiteLink to="/faq" className={TEXT_LINK}>
                All questions
              </SiteLink>
            </p>
          </div>
          <Reveal>
            <Faq questions={QUESTIONS} />
          </Reveal>
        </div>
      </Section>

      <Closing />
    </SitePage>
  );
}
