import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { defaultUserSettings } from '@zero/server/schemas';
import { useTRPC } from '@/providers/query-provider';
import { getBrowserTimezone } from '@/lib/timezones';
import { useSettings } from '@/hooks/use-settings';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import { useTheme } from 'next-themes';
import DOMPurify from 'dompurify';
import { toast } from 'sonner';

interface MailContentProps {
  id: string;
  html: string;
  senderEmail: string;
}

export function MailContent({ id, html, senderEmail }: MailContentProps) {
  const { data, refetch } = useSettings();
  const queryClient = useQueryClient();
  const isTrustedSender = useMemo(
    () => data?.settings?.externalImages || data?.settings?.trustedSenders?.includes(senderEmail),
    [data?.settings, senderEmail],
  );
  const [cspViolation, setCspViolation] = useState(false);
  const [imagePermission, setImagePermission] = useState<{ id: string; enabled: boolean } | null>(
    null,
  );
  const temporaryImagesEnabled = imagePermission?.id === id && imagePermission.enabled;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const cleanupFrameRef = useRef<(() => void) | null>(null);
  const [frameHeight, setFrameHeight] = useState(160);
  const [plainText, setPlainText] = useState(false);
  const { resolvedTheme } = useTheme();
  const trpc = useTRPC();

  const { mutateAsync: saveUserSettings } = useMutation({
    ...trpc.settings.save.mutationOptions(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const { mutateAsync: trustSender } = useMutation({
    mutationFn: async () => {
      const existingSettings = data?.settings ?? {
        ...defaultUserSettings,
        timezone: getBrowserTimezone(),
      };

      const { success } = await saveUserSettings({
        ...existingSettings,
        trustedSenders: data?.settings?.trustedSenders
          ? data.settings.trustedSenders.concat(senderEmail)
          : [senderEmail],
      });

      if (!success) {
        throw new Error('Failed to trust sender');
      }
    },
    onSuccess: () => {
      refetch();
    },
    onError: () => {
      toast.error('Failed to trust sender');
    },
  });

  const { mutateAsync: processEmailContent } = useMutation(
    trpc.mail.processEmailContent.mutationOptions(),
  );

  const {
    data: processedData,
    isPending,
    isError,
    refetch: retryContent,
  } = useQuery({
    queryKey: [
      'email-content',
      id,
      html,
      Boolean(isTrustedSender || temporaryImagesEnabled),
      resolvedTheme,
    ],
    queryFn: async () => {
      const result = await processEmailContent({
        html,
        shouldLoadImages: Boolean(isTrustedSender || temporaryImagesEnabled),
        theme: (resolvedTheme as 'light' | 'dark') || 'light',
      });

      return {
        html: result.processedHtml,
        hasBlockedImages: result.hasBlockedImages,
      };
    },
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });

  useEffect(() => {
    setImagePermission(null);
    setCspViolation(false);
    setPlainText(false);
  }, [id, senderEmail]);

  useEffect(() => {
    setCspViolation(Boolean(processedData?.hasBlockedImages));
  }, [processedData]);

  const source = useMemo(() => {
    if (!processedData) return '';
    const safeHtml = DOMPurify.sanitize(processedData.html, {
      WHOLE_DOCUMENT: true,
      ADD_TAGS: ['style', 'details', 'summary'],
      FORBID_TAGS: [
        'base',
        'meta',
        'iframe',
        'form',
        'object',
        'embed',
        'svg',
        'math',
        'script',
        'link',
      ],
      FORBID_ATTR: ['srcdoc', 'action', 'formaction'],
    });
    const document = new DOMParser().parseFromString(safeHtml, 'text/html');
    const imageSources = isTrustedSender || temporaryImagesEnabled ? 'https: http: data:' : 'data:';
    const policy = `default-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; font-src 'none'; style-src 'unsafe-inline'; img-src ${imageSources};`;
    return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${document.head.innerHTML}<style>html,body{margin:0;padding:0;background:#fff;color:#202124;font:14px/1.5 Arial,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}body{padding:12px}a{overflow-wrap:anywhere}</style></head><body>${document.body.innerHTML}</body></html>`;
  }, [processedData, isTrustedSender, temporaryImagesEnabled]);

  const onFrameLoad = useCallback(() => {
    cleanupFrameRef.current?.();
    const frame = frameRef.current;
    const document = frame?.contentDocument;
    if (!frame || !document?.body) return;
    const resize = () => {
      const height = Math.max(
        document.body.scrollHeight,
        document.body.getBoundingClientRect().height,
      );
      setFrameHeight(Math.max(120, Math.min(8000, Math.ceil(height) + 2)));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(document.body);
    const handleClick = (event: Event) => {
      const target = event.target;
      // Event targets belong to the iframe realm, so parent instanceof Element is false.
      const element =
        target && 'nodeType' in target && target.nodeType === 1 ? (target as Element) : null;
      const link = element?.closest('a');
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute('href')?.trim();
      if (!href) return;
      if (href.startsWith('#')) {
        try {
          document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
        } catch {}
        return;
      }
      try {
        const url = new URL(href);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          window.open(url.href, '_blank', 'noopener,noreferrer');
        } else if (url.protocol === 'mailto:' || url.protocol === 'tel:') {
          window.location.href = url.href;
        }
      } catch {
        /* Relative email links have no trusted base URL. */
      }
    };
    const showImageFallback = (image: HTMLImageElement) => {
      if (!image.isConnected) return;
      const fallback = document.createElement('span');
      fallback.textContent = image.alt ? `Image unavailable: ${image.alt}` : 'Image unavailable';
      fallback.style.cssText =
        'display:inline-block;padding:6px;border:1px solid #ddd;color:#555;font:13px/1.4 Arial,sans-serif';
      image.replaceWith(fallback);
      resize();
    };
    const handleImageError = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.tagName === 'IMG') showImageFallback(target as HTMLImageElement);
    };
    document.addEventListener('error', handleImageError, true);
    for (const image of Array.from(document.images)) {
      if (image.complete && image.naturalWidth === 0) showImageFallback(image);
    }
    document.addEventListener('click', handleClick, true);
    document.addEventListener('auxclick', handleClick, true);
    resize();
    cleanupFrameRef.current = () => {
      observer.disconnect();
      document.removeEventListener('error', handleImageError, true);
      document.removeEventListener('click', handleClick, true);
      document.removeEventListener('auxclick', handleClick, true);
    };
  }, []);

  useEffect(() => () => cleanupFrameRef.current?.(), [source]);

  const recoveredText = useMemo(() => {
    const clean = DOMPurify.sanitize(html, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] });
    return new DOMParser().parseFromString(clean, 'text/html').body.textContent ?? '';
  }, [html]);

  return (
    <>
      {cspViolation && !isTrustedSender && !data?.settings?.externalImages && (
        <div className="flex flex-wrap items-center gap-2 bg-amber-600/20 px-4 py-2 text-sm text-amber-700 dark:text-amber-300">
          <p>{m['common.actions.hiddenImagesWarning']()}</p>
          <button
            onClick={() => setImagePermission({ id, enabled: !temporaryImagesEnabled })}
            className="ml-2 cursor-pointer underline"
          >
            {temporaryImagesEnabled
              ? m['common.actions.disableImages']()
              : m['common.actions.showImages']()}
          </button>
          <button
            onClick={async () => {
              try {
                await trustSender();
              } catch (error) {
                console.error('Error trusting sender:', error);
              }
            }}
            className="ml-2 cursor-pointer underline"
          >
            {m['common.actions.trustSender']()}
          </button>
        </div>
      )}
      {isPending && (
        <p role="status" className="text-muted-foreground px-4 py-3 text-sm">
          Loading message...
        </p>
      )}
      {isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
          <span>Message layout could not load.</span>
          <Button variant="outline" size="sm" onClick={() => void retryContent()}>
            Retry
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setPlainText((value) => !value)}>
            {plainText ? 'Hide plain text' : 'Read plain text'}
          </Button>
        </div>
      )}
      {plainText ? (
        <pre className="whitespace-pre-wrap break-words px-4 py-3 font-sans text-sm">
          {recoveredText}
        </pre>
      ) : source ? (
        <div className="mail-content min-w-0 max-w-full overflow-hidden px-4">
          <iframe
            key={id}
            ref={frameRef}
            title="Email message"
            sandbox="allow-same-origin"
            referrerPolicy="no-referrer"
            srcDoc={source}
            onLoad={onFrameLoad}
            className="block w-full rounded-md border-0 bg-white"
            style={{ height: frameHeight }}
          />
        </div>
      ) : null}
    </>
  );
}
