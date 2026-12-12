import {
  Closing,
  Container,
  PageHero,
  Reveal,
  Section,
  SectionTitle,
  SitePage,
} from '@/components/marketing/site';
import { Phone, Photo } from '@/components/marketing/screen';
import { ButtonLink } from '@/components/marketing/link';
import { pageMeta } from '@/lib/site-config';

export const meta = () =>
  pageMeta(
    'Apps',
    'Todus in the browser, on iPhone and on Mac. The apps are in private beta and invite only.',
    '/apps',
  );

const APPS = [
  {
    name: 'Web',
    state: 'Open for everyone with an invite',
    needs: 'Chrome, Safari, Edge or Firefox, on a computer or a phone',
    text: 'The whole of Todus in a browser tab. Nothing to install, and it works on your phone too.',
  },
  {
    name: 'iPhone',
    state: 'Being tested, not in the App Store yet',
    needs: 'iOS 18 or later',
    text: 'Made for the phone from the start. Talk to add a task, get reminders, and keep your day on the home screen.',
  },
  {
    name: 'Mac',
    state: 'Being tested, no public download yet',
    needs: 'macOS 15 or later',
    text: 'A real Mac app with its own window, menus and shortcuts. It can run an AI model on the Mac itself.',
  },
];

export default function Apps() {
  return (
    <SitePage>
      <PageHero
        first="Your day follows you,"
        second="from desk to pocket"
        text="Start on the computer and finish on the phone. Your mail, tasks and docs are the same everywhere."
      >
        <ButtonLink to="/contact">Ask for an invite</ButtonLink>
      </PageHero>

      <Container className="pt-12 sm:pt-16">
        <Photo name="hero" className="h-[460px] overflow-hidden px-6 pt-12 sm:h-[620px] sm:pt-16">
          <div className="flex justify-center gap-6 lg:gap-10">
            <Phone
              name="ios-email"
              alt="An email in Todus for iPhone"
              className="mt-32 hidden h-max w-[270px] shrink-0 md:block"
            />
            <Phone
              name="ios-inbox"
              alt="The inbox in Todus for iPhone"
              className="h-max w-[260px] shrink-0 sm:w-[290px]"
            />
            <Phone
              name="ios-tasks"
              alt="Tasks in Todus for iPhone"
              className="mt-32 hidden h-max w-[270px] shrink-0 lg:block"
            />
          </div>
        </Photo>
      </Container>

      <Section>
        <SectionTitle title="Three apps, one Todus" />
        <div className="mt-10 sm:mt-14">
          {APPS.map((app) => (
            <Reveal
              key={app.name}
              className="border-(--site-line) grid gap-x-10 gap-y-3 border-t py-8 sm:py-10 lg:grid-cols-[1fr_2fr_2fr]"
            >
              <h3 className="text-2xl font-medium tracking-[-0.02em]">{app.name}</h3>
              <p className="text-(--site-soft) max-w-[440px] text-pretty text-base leading-relaxed sm:text-lg">
                {app.text}
              </p>
              <div className="text-base leading-relaxed lg:pl-10">
                <p>{app.state}</p>
                <p className="text-(--site-soft)">{app.needs}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </Section>

      <Closing />
    </SitePage>
  );
}
