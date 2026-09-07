// Call only after this connection has been verified as owned by the current user.
export function loadBrowserAccountSignature(connectionId: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(`web_signature_${connectionId}`);
  } catch {
    return null;
  }
}

export function resolveAccountSignature(
  signatures: Record<string, string>,
  connectionId: string,
  browserValue: string | null,
): { text: string; source: 'server' | 'browser' | 'none' } {
  if (Object.prototype.hasOwnProperty.call(signatures, connectionId)) {
    return { text: signatures[connectionId] ?? '', source: 'server' };
  }
  return browserValue === null
    ? { text: '', source: 'none' }
    : { text: browserValue, source: 'browser' };
}

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeEmailText(text: string): string {
  return text.replace(/[&<>"']/g, (character) => htmlEntities[character] ?? character);
}

export function buildEmailSignature(text: string, includeTodus: boolean): string {
  const escaped = escapeEmailText(text.trim());
  const personal = escaped
    ? `<p style="white-space:pre-wrap">${escaped.replace(/\r?\n/g, '<br>')}</p>`
    : '';
  const brand = includeTodus
    ? '<p style="color:#666;font-size:12px">Sent via <a href="https://todus.app/">Todus</a></p>'
    : '';
  return personal + brand;
}
