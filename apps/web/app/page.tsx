import { SmoothScrollProvider } from '@/components/providers/smooth-scroll';
import HomeContent from '@/components/home/HomeContent';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import { redirect } from 'react-router';

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  // `/mail` resolves openOnLaunch / resumeLastViewedPage; don't hard-code the inbox.
  if (session?.user?.id) throw redirect('/mail');
  return null;
}

export default function Home() {
  return (
    <SmoothScrollProvider>
      <HomeContent />
    </SmoothScrollProvider>
  );
}
