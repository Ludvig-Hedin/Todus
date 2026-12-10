/**
 * Private beta gate: while `TODUS_INVITE_ONLY` is "true", new accounts can only
 * be created for emails on the invite list. Existing accounts are untouched
 * (this only runs when a brand-new `user` row is about to be created), so
 * everyone who already has an account keeps signing in as before.
 *
 * - `TODUS_INVITE_ONLY`: plain var, set per environment in wrangler.jsonc.
 * - `TODUS_INVITED_EMAILS`: comma-separated emails, stored as a Wrangler secret
 *   (`wrangler secret put TODUS_INVITED_EMAILS --env production`) so the list
 *   never lands in this open-source repo. Entries starting with `@` allow a
 *   whole domain, e.g. `@todus.app`.
 *
 * Read through a loose record instead of `ZeroEnv` so the gate stays a
 * self-contained switch with no schema or type churn.
 */
import { env } from '../env';

type InviteEnv = {
  TODUS_INVITE_ONLY?: string;
  TODUS_INVITED_EMAILS?: string;
};

export const INVITE_ONLY_MESSAGE =
  'Todus is in a private beta and you need an invite to join. If you already have an account, sign in instead.';

export function isInviteOnly(source: InviteEnv = env as unknown as InviteEnv): boolean {
  return (source.TODUS_INVITE_ONLY ?? '').trim().toLowerCase() === 'true';
}

export function parseInviteList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** True when a new account may be created for this email. */
export function isEmailInvited(
  email: string | null | undefined,
  source: InviteEnv = env as unknown as InviteEnv,
): boolean {
  if (!isInviteOnly(source)) return true;
  const normalized = (email ?? '').trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;
  const invited = parseInviteList(source.TODUS_INVITED_EMAILS);
  if (invited.has(normalized)) return true;
  const domain = normalized.slice(normalized.lastIndexOf('@'));
  return invited.has(domain);
}
