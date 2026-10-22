// Local scripts use CF_API_TOKEN when set, otherwise the logged-in Wrangler OAuth token.
// The token is only kept in memory and never printed.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ACCOUNT_ID = '7e953f5245e669d7d7045be1b97ea295';

export function localToken(): string {
  if (process.env.CF_API_TOKEN) return process.env.CF_API_TOKEN;
  const path = join(homedir(), 'Library/Preferences/.wrangler/config/default.toml');
  const match = readFileSync(path, 'utf8').match(/^oauth_token\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('No CF_API_TOKEN and no Wrangler login. Run `npx wrangler login`.');
  return match[1];
}
