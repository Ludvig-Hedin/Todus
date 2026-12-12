import type { PhotoName, ScreenName } from './images';
import { Detail, Photo, Shot } from './screen';
import { cn } from '@/lib/utils';
import { Reveal } from './site';

export type Feature = {
  id: string;
  title: string;
  text: string;
  points: string[];
  photo: PhotoName;
  wide: ScreenName;
  phone: ScreenName;
  box: { x: number; y: number; width: number; of: number };
  alt: string;
};

/** One part of the app: words on one side, a readable piece of the real screen on the other. */
export function FeatureRow({ feature, flip }: { feature: Feature; flip?: boolean }) {
  const { title, text, points, photo, wide, phone, box, alt } = feature;
  return (
    <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-20">
      <Reveal className={cn('lg:max-w-[480px]', flip && 'lg:order-2 lg:justify-self-end')}>
        <h3 className="text-balance text-[26px] font-medium leading-[1.15] tracking-[-0.025em] sm:text-[34px]">
          {title}
        </h3>
        <p className="text-(--site-soft) mt-4 text-pretty text-base leading-relaxed sm:text-lg">
          {text}
        </p>
        <ul className="mt-7">
          {points.map((point) => (
            <li
              key={point}
              className="border-(--site-line) text-pretty border-t py-3.5 text-base leading-snug"
            >
              {point}
            </li>
          ))}
        </ul>
      </Reveal>
      <Reveal>
        <Photo name={photo} covered>
          <div className="relative hidden aspect-[6/5] sm:block">
            <Detail
              name={wide}
              alt={alt}
              box={box}
              className="absolute -bottom-0.5 -right-0.5 left-[9%] top-[11%] rounded-tl-[14px]"
            />
          </div>
          <div className="px-[13%] pt-10 sm:hidden">
            <div className="aspect-[390/600] overflow-hidden rounded-t-[26px] ring-1 ring-black/[0.07] dark:ring-white/10">
              <Shot name={phone} alt={alt} className="h-auto w-full" />
            </div>
          </div>
        </Photo>
      </Reveal>
    </div>
  );
}
