import { useConnectionScope, useTRPC, useTRPCClient } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';

export const useConnections = () => {
  const trpc = useTRPC();
  const connectionsQuery = useQuery(trpc.connections.list.queryOptions());
  return connectionsQuery;
};

export const useActiveConnection = () => {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const connectionId = useConnectionScope();
  const connectionsQuery = useQuery({
    ...trpc.connections.getDefault.queryOptions(),
    queryKey: connectionId
      ? [['connections', 'scopedActive'], { connectionId }]
      : trpc.connections.getDefault.queryKey(),
    queryFn: async ({ signal }) => {
      if (!connectionId) return client.connections.getDefault.query(undefined, { signal });
      const result = await client.connections.list.query(undefined, { signal });
      const connection = result.connections.find((item) => item.id === connectionId);
      if (!connection) throw new Error('This email account is unavailable.');
      return connection;
    },
    staleTime: 1000 * 60 * 60,
    gcTime: 1000 * 60 * 60 * 24,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchOnReconnect: false,
  });
  return connectionsQuery;
};
