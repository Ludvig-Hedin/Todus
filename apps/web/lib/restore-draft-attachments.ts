import type { Outputs } from '@zero/server/trpc';

// A draft must keep every file before the editor can save changes back to its provider.
export function restoreDraftAttachments(attachments: Outputs['drafts']['get']['attachments']) {
  return (attachments ?? []).map((attachment) => {
    try {
      if (typeof attachment.body !== 'string') throw new Error('Missing attachment body');
      const base64 = attachment.body.replace(/-/g, '+').replace(/_/g, '/');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error('Invalid attachment body');
      const unpadded = base64.replace(/=+$/, '');
      if (unpadded.length % 4 === 1) throw new Error('Invalid attachment body');
      const decoded = atob(unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '='));
      if (decoded.length !== attachment.size) throw new Error('Incomplete attachment body');
      const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
      return new File([bytes], attachment.filename, { type: attachment.mimeType });
    } catch {
      throw new Error(`Could not restore attachment "${attachment.filename}". Reload this draft.`);
    }
  });
}
