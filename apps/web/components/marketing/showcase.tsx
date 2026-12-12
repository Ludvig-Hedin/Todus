import { useRef, useState, type KeyboardEvent } from 'react';
import type { ScreenName } from './images';
import { Photo, Shot } from './screen';
import { cn } from '@/lib/utils';

const TABS: { id: string; title: string; text: string; wide: ScreenName; phone: ScreenName }[] = [
  {
    id: 'today',
    title: 'Today',
    text: 'What needs you, what is booked and what just came in.',
    wide: 'home',
    phone: 'phone-home',
  },
  {
    id: 'email',
    title: 'Email',
    text: 'See what each email wants, then answer it or plan it.',
    wide: 'inbox',
    phone: 'phone-email',
  },
  {
    id: 'calendar',
    title: 'Calendar',
    text: 'Your Google calendars, in the same window as your mail.',
    wide: 'calendar',
    phone: 'phone-calendar',
  },
  {
    id: 'tasks',
    title: 'Tasks',
    text: 'A list, a board or a table, made straight from your mail.',
    wide: 'tasks',
    phone: 'phone-tasks',
  },
  {
    id: 'assistant',
    title: 'Assistant',
    text: 'Ask what is waiting for you and have the reply drafted.',
    wide: 'chat',
    phone: 'phone-chat',
  },
];

/** The big picture in the hero. The tabs under it change what the app shows. */
export function Showcase() {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (active + step + TABS.length) % TABS.length;
    setActive(next);
    buttons.current[next]?.focus();
  };

  return (
    <div>
      <div id="showcase-panel" role="tabpanel" aria-labelledby={`showcase-${TABS[active]!.id}`}>
        <Photo name="hero" className="px-[13%] pt-10 sm:px-[7%] sm:pt-[6%]">
          <div className="relative aspect-[390/600] overflow-hidden rounded-t-[26px] ring-1 ring-black/[0.07] sm:aspect-[1280/728] sm:rounded-t-[14px] dark:ring-white/10">
            {TABS.map((tab, i) => (
              <div
                key={tab.id}
                aria-hidden={i !== active}
                className={cn(
                  'absolute inset-0 transition-opacity duration-300 ease-out',
                  i === active ? 'z-10 opacity-100' : 'opacity-0 delay-100',
                )}
              >
                <div className="hidden sm:block">
                  <Shot
                    name={tab.wide}
                    alt={`${tab.title} in Todus on the web`}
                    className="h-auto w-full"
                  />
                </div>
                <div className="sm:hidden">
                  <Shot
                    name={tab.phone}
                    alt={`${tab.title} in Todus on a phone`}
                    className="h-auto w-full"
                  />
                </div>
              </div>
            ))}
          </div>
        </Photo>
      </div>

      <div
        role="tablist"
        aria-label="Parts of Todus"
        onKeyDown={onKeyDown}
        className="mt-4 grid sm:mt-6 sm:grid-cols-5 sm:gap-6"
      >
        {TABS.map((tab, i) => (
          <button
            key={tab.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            id={`showcase-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={i === active}
            aria-controls="showcase-panel"
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            className={cn(
              'group flex cursor-pointer flex-col items-start justify-start border-t py-3.5 text-left transition-colors duration-200 sm:pb-0 sm:pt-4',
              i === active ? 'border-(--site-ink)' : 'border-(--site-line)',
            )}
          >
            <span
              className={cn(
                'block text-base font-medium transition-colors duration-200',
                i === active
                  ? 'text-(--site-ink)'
                  : 'text-(--site-faint) group-hover:text-(--site-ink)',
              )}
            >
              {tab.title}
            </span>
            {/* Every text keeps its place on wide screens; a phone shows only the open one. */}
            <span
              className={cn(
                'mt-1 min-h-[2.9rem] text-pretty text-sm leading-relaxed transition-colors duration-200 sm:block',
                i === active ? 'text-(--site-soft) block' : 'text-(--site-faint) hidden',
              )}
            >
              {tab.text}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
