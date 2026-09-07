import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@/lib/auth-client';

export function useSettings(options?: { freshOnMount?: boolean }) {
  const { data: session } = useSession();
  const trpc = useTRPC();

  const settingsQuery = useQuery(
    trpc.settings.get.queryOptions(void 0, {
      enabled: !!session?.user?.id,
      staleTime: Infinity,
      ...(options?.freshOnMount ? { refetchOnMount: 'always' as const } : {}),
    }),
  );

  return settingsQuery;
}
