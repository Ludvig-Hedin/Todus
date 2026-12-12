import {
  Closing,
  Container,
  PageHero,
  Reveal,
  Section,
  SectionTitle,
  SitePage,
} from '@/components/marketing/site';
import type { PhotoName, ScreenName } from '@/components/marketing/images';
import { Photo, Shot, Window } from '@/components/marketing/screen';
import { SiteLink, TEXT_LINK } from '@/components/marketing/link';
import { pageMeta } from '@/lib/site-config';

export const meta = () =>
  pageMeta(
    'Features',
    'What Todus does with your email, calendar, tasks and docs. Todus is in private beta and invite only.',
    '/features',
  );

const PARTS: {
  id: string;
  name: string;
  title: string;
  text: string;
  photo: PhotoName;
  wide: ScreenName;
  phone: ScreenName;
  points: [string, string][];
}[] = [
  {
    id: 'email',
    name: 'Email',
    title: 'Email that gets done',
    text: 'All your Gmail accounts in one inbox, with what each email wants from you at the top.',
    photo: 'email',
    wide: 'inbox',
    phone: 'phone-email',
    points: [
      ['What it wants', 'Todus picks out the things an email asks you to do.'],
      ['Snooze', 'Put an email away and have it back on the day you need it.'],
      ['Send later', 'Pick a time for an email, or turn on undo send and change your mind.'],
      ['People', 'Turn the inbox into a list of people and read everything from one of them.'],
      ['Labels and views', 'Use your Gmail labels, and save the filters you use a lot.'],
      ['Templates and signatures', 'Save answers you write often, and sign off your own way.'],
    ],
  },
  {
    id: 'calendar',
    name: 'Calendar',
    title: 'A calendar that is already open',
    text: 'Your Google calendars sit in the same window as the emails about them.',
    photo: 'calendar',
    wide: 'calendar',
    phone: 'phone-calendar',
    points: [
      ['Five ways to look', 'Day, week, month, year or a plain list.'],
      ['Guests', 'Invite people and answer invitations without leaving Todus.'],
      ['Free times', 'Pick a few times you are free and put them straight into a reply.'],
      ['Events from email', 'Turn an email into an event, with the details filled in.'],
      ['Tasks with a date', 'See what is due next to what is booked.'],
      ['Several calendars', 'Show or hide each one. Work and private stay apart.'],
    ],
  },
  {
    id: 'tasks',
    name: 'Tasks',
    title: 'Tasks without the retyping',
    text: 'Make a task straight from an email. On iPhone, one tap takes you back to it.',
    photo: 'tasks',
    wide: 'tasks',
    phone: 'phone-tasks',
    points: [
      ['Write it like you say it', '“Call Nadia on Friday” becomes a task with the right date.'],
      ['List, board, table, dates', 'The same tasks, in the shape that suits what you are doing.'],
      ['Folders', 'Keep a project together: its tasks, emails and documents.'],
      ['Organize', 'Let Todus suggest folders, then keep the ones you like.'],
      ['Priorities', 'Mark what matters, and sort the rest after it.'],
      ['Apple Reminders', 'Bring in what you already have in Reminders on iPhone and Mac.'],
    ],
  },
  {
    id: 'assistant',
    name: 'Assistant',
    title: 'An assistant that knows your day',
    text: 'It can look in your mail, calendar and tasks, so you can ask about your own things.',
    photo: 'assistant',
    wide: 'chat',
    phone: 'phone-chat',
    points: [
      ['Ask', '“What do I need to answer today?” gets you a short list.'],
      ['Drafts', 'Say what you want to answer. It writes the email.'],
      ['Your tone', 'Pick professional, casual or concise.'],
      ['Briefing', 'Start with what needs you and who you are waiting for.'],
      ['Saved chats', 'Keep a conversation in the folder of the project it is about.'],
      [
        'Your choice of AI',
        'Pick which model answers you. The Mac app can also run one on the Mac itself.',
      ],
    ],
  },
  {
    id: 'docs',
    name: 'Docs',
    title: 'A page for the longer thoughts',
    text: 'Notes, plans and proposals in a quiet editor.',
    photo: 'tasks',
    wide: 'docs',
    phone: 'phone-docs',
    points: [
      ['Plain writing', 'Headings, lists and links, and nothing in the way.'],
      ['Stars', 'Pin the pages you open every day.'],
      ['Search', 'Find a page by any word in it.'],
    ],
  },
];

export default function Features() {
  return (
    <SitePage>
      <PageHero
        first="Everything you do all day,"
        second="in one app"
        text="This is what works in Todus right now. We are still building, so expect it to grow and change."
      />
      <Container>
        <nav
          aria-label="On this page"
          className="mt-9 flex flex-wrap justify-center gap-x-6 gap-y-3"
        >
          {PARTS.map((part) => (
            <SiteLink key={part.id} to={`#${part.id}`} className={TEXT_LINK}>
              {part.name}
            </SiteLink>
          ))}
        </nav>
      </Container>

      {PARTS.map((part) => (
        <Section key={part.id} id={part.id}>
          <SectionTitle title={part.title} text={part.text} />
          <Reveal className="mt-10 sm:mt-14">
            <Photo name={part.photo} className="px-[13%] pt-10 sm:px-[7%] sm:pt-[6%]">
              <div className="hidden aspect-[1280/728] overflow-hidden sm:block">
                <Window name={part.wide} alt={`${part.name} in Todus`} />
              </div>
              <div className="aspect-[390/600] overflow-hidden rounded-t-[26px] ring-1 ring-black/[0.07] sm:hidden dark:ring-white/10">
                <Shot
                  name={part.phone}
                  alt={`${part.name} in Todus on a phone`}
                  className="h-auto w-full"
                />
              </div>
            </Photo>
          </Reveal>
          <Reveal>
            <dl className="mt-8 grid gap-x-10 sm:mt-10 sm:grid-cols-2 lg:grid-cols-3">
              {part.points.map(([title, text]) => (
                <div key={title} className="border-(--site-line) border-t pb-8 pt-4">
                  <dt className="text-base font-medium">{title}</dt>
                  <dd className="text-(--site-soft) mt-1 max-w-[360px] text-pretty text-base leading-relaxed">
                    {text}
                  </dd>
                </div>
              ))}
            </dl>
          </Reveal>
        </Section>
      ))}

      <Closing next={{ to: '/apps', label: 'See the apps' }} />
    </SitePage>
  );
}
