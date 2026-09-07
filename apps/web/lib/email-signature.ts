export function loadAccountSignature(connectionId?: string | null): string {
  if (!connectionId || typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(`web_signature_${connectionId}`) ?? '';
  } catch {
    return '';
  }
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
