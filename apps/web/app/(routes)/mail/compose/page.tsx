import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { redirect } from 'react-router';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  const url = new URL(request.url);
  if (url.searchParams.get('to')?.startsWith('mailto:')) {
    throw redirect(
      `/mail/compose/handle-mailto?mailto=${encodeURIComponent(url.searchParams.get('to') ?? '')}`,
    );
  }

  // The mail shell owns one composer. A second route-level editor can race its draft saves.
  url.searchParams.set('isComposeOpen', 'true');
  throw redirect(`/mail/inbox?${url.searchParams.toString()}`);
}

export default function ComposePage() {
  return null;
}
