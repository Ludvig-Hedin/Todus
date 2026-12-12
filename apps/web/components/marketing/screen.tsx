import { PHOTOS, SCREENS, type PhotoName, type ScreenName } from './images';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Large rounded photo that the product pictures stand on. */
export function Photo({
  name,
  children,
  className,
  covered,
}: {
  name: PhotoName;
  children?: ReactNode;
  className?: string;
  /** A picture covers the lower right corner, so keep the photo from shining through its edge. */
  covered?: boolean;
}) {
  const photo = PHOTOS[name];
  return (
    <div className="relative isolate overflow-hidden rounded-[20px] sm:rounded-[24px]">
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 -z-10 bg-cover bg-center',
          SHADE[name] ?? 'dark:brightness-[0.72]',
          covered && 'sm:overflow-hidden sm:rounded-br-[80px]',
        )}
        style={{ backgroundImage: `url(${photo.blur})` }}
      >
        <img
          src={`/site/photo-${name}.webp`}
          alt=""
          width={photo.width}
          height={photo.height}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      </div>
      <div className={className}>{children}</div>
    </div>
  );
}

/**
 * A real picture of the app, in the visitor's own light or dark look. The one
 * that is not shown is `display: none` and lazy, so it is never downloaded.
 */
export function Shot({
  name,
  alt,
  className,
  style,
}: {
  name: ScreenName;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { width, height } = SCREENS[name];
  return (
    <>
      {(['light', 'dark'] as const).map((look) => (
        <img
          key={look}
          src={`/site/${name}-${look}.webp`}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          style={style}
          className={cn(
            className,
            look === 'light' ? 'bg-[#f5f5f5] dark:hidden' : 'hidden bg-[#141416] dark:block',
          )}
        />
      ))}
    </>
  );
}

/** Photos with text on them need more shade in the dark look. */
const SHADE: Partial<Record<PhotoName, string>> = { phone: 'dark:brightness-[0.42]', closing: '' };

const EDGE = 'ring-1 ring-black/[0.07] dark:ring-white/10';

/** App window standing on the bottom edge of its photo. */
export function Window({ name, alt }: { name: ScreenName; alt: string }) {
  return (
    <div className={cn('overflow-hidden rounded-t-[10px] sm:rounded-t-[14px]', EDGE)}>
      <Shot name={name} alt={alt} className="block h-auto w-full" />
    </div>
  );
}

/** One part of an app window, big enough to read. `box` is in app pixels. */
export function Detail({
  name,
  alt,
  box,
  className,
}: {
  name: ScreenName;
  alt: string;
  /** Left, top and width of the part, and the width of the whole window. */
  box: { x: number; y: number; width: number; of: number };
  className?: string;
}) {
  const ratio = SCREENS[name].height / SCREENS[name].width;
  return (
    <div className={cn('overflow-hidden', EDGE, className)}>
      <Shot
        name={name}
        alt={alt}
        className="max-w-none"
        style={{
          width: `${(box.of / box.width) * 100}%`,
          height: 'auto',
          transform: `translate(${(-box.x / box.of) * 100}%, ${(-box.y / (box.of * ratio)) * 100}%)`,
        }}
      />
    </div>
  );
}

/** Phone around a picture of the app. */
export function Phone({
  name,
  alt,
  className,
}: {
  name: ScreenName;
  alt: string;
  className?: string;
}) {
  return (
    <div className={cn('rounded-[48px] bg-[#111] p-[9px] ring-1 ring-white/15', className)}>
      <div className="overflow-hidden rounded-[40px]">
        <Shot name={name} alt={alt} className="block h-auto w-full" />
      </div>
    </div>
  );
}
