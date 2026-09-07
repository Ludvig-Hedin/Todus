export const MAX_INLINE_IMAGE_BYTES = 1024 * 1024;

// Only embedded raster images may bypass the remote-image preference.
export function inlineImageDataUrl(mimeType: string, data: string) {
  const mime = mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mimeType.toLowerCase();
  if (!/^image\/(?:png|jpeg|gif|webp|avif)$/.test(mime)) return null;
  if (!data || data.length > Math.ceil(MAX_INLINE_IMAGE_BYTES / 3) * 4) return null;
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) return null;
  const unpadded = normalized.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) return null;
  const base64 = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '=');
  const bytes = Math.floor((unpadded.length * 3) / 4);
  if (bytes === 0 || bytes > MAX_INLINE_IMAGE_BYTES) return null;
  let prefix: string;
  try {
    prefix = atob(base64.slice(0, 64));
  } catch {
    return null;
  }
  const valid =
    (mime === 'image/png' && prefix.startsWith('\x89PNG\r\n\x1a\n')) ||
    (mime === 'image/jpeg' && prefix.startsWith('\xff\xd8\xff')) ||
    (mime === 'image/gif' && /^(?:GIF87a|GIF89a)/.test(prefix)) ||
    (mime === 'image/webp' && prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP') ||
    (mime === 'image/avif' &&
      prefix.slice(4, 8) === 'ftyp' &&
      /(?:avif|avis)/.test(prefix.slice(8)));
  return valid ? { url: `data:${mime};base64,${base64}`, bytes } : null;
}

export function parseInlineImageDataUrl(source: string) {
  if (source.length > Math.ceil(MAX_INLINE_IMAGE_BYTES / 3) * 4 + 64) return null;
  const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=_-]+)$/i.exec(source);
  return match?.[1] && match[2] ? inlineImageDataUrl(match[1], match[2]) : null;
}
