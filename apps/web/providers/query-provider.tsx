import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
  hashKey,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  PersistQueryClientProvider,
  type PersistedClient,
  type Persister,
} from '@tanstack/react-query-persist-client';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type PropsWithChildren,
} from 'react';
import { createTRPCContext } from '@trpc/tanstack-react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { signOut, useSession } from '@/lib/auth-client';
import type { AppRouter } from '@zero/server/trpc';
import { CACHE_BURST_KEY } from '@/lib/constants';
import { get, set, del } from 'idb-keyval';
import superjson from 'superjson';

// CR-001: Guard with import.meta.env.DEV so Vite tree-shakes the bypass in production builds
const parityAuthBypass =
  import.meta.env.DEV &&
  (String(import.meta.env.VITE_PUBLIC_PARITY_AUTH_BYPASS ?? '').toLowerCase() === '1' ||
    String(import.meta.env.VITE_PUBLIC_PARITY_AUTH_BYPASS ?? '').toLowerCase() === 'true');

function createIDBPersister(idbValidKey: IDBValidKey = 'zero-query-cache') {
  return {
    persistClient: async (client: PersistedClient) => {
      await set(idbValidKey, client);
    },
    restoreClient: async () => {
      return await get<PersistedClient>(idbValidKey);
    },
    removeClient: async () => {
      await del(idbValidKey);
    },
  } satisfies Persister;
}

export const makeQueryClient = (connectionId: string | null) =>
  new QueryClient({
    queryCache: new QueryCache({
      onError: (err, { meta }) => {
        if (meta && meta.noGlobalError === true) return;
        if (meta && typeof meta.customError === 'string') console.error(meta.customError);
        else if (
          err.message === 'Required scopes missing' ||
          err.message.includes('Invalid connection')
        ) {
          if (parityAuthBypass) return;
          signOut({
            fetchOptions: {
              onSuccess: () => {
                if (window.location.href.includes('/login')) return;
                window.location.href = '/login?error=required_scopes_missing';
              },
            },
          });
        } else console.error(err.message || 'Something went wrong');
      },
    }),
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        queryKeyHashFn: (queryKey) => hashKey([{ connectionId }, ...queryKey]),
        gcTime: 1000 * 60 * 60 * 24, // 24 hours,
        networkMode: 'offlineFirst', // serve IDB cache immediately, fetch in background
      },
      mutations: {
        onError: (err) => console.error(err.message),
        networkMode: 'offlineFirst', // pause mutations when offline, auto-retry on reconnect
        // Mutations are not generally idempotent. Retrying after a committed
        // response is lost can duplicate sends, tasks, events, and drafts.
        retry: false,
      },
    },
  });

const getUrl = () => import.meta.env.VITE_PUBLIC_BACKEND_URL + '/api/trpc';

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

const createAccountClient = (connectionId: string | null) =>
  createTRPCClient<AppRouter>({
    links: [
      // loggerLink({ enabled: () => true }),
      httpBatchLink({
        transformer: superjson,
        url: connectionId
          ? `${getUrl()}?connectionId=${encodeURIComponent(connectionId)}`
          : getUrl(),
        methodOverride: 'POST',
        // `maxItems: 1` disables batching entirely. The Drafts folder renders
        // `useDraft(message.id)` per row, so on a folder with 100 drafts that
        // becomes 100 separate HTTP requests. Allow up to 10 procedures per
        // batched POST keeps payloads small while collapsing per-row queries.
        maxItems: 10,
        fetch: (url, options) =>
          fetch(url, { ...(options as RequestInit), credentials: 'include' }).then((res) => {
            const currentPath = new URL(window.location.href).pathname;
            const redirectPath = res.headers.get('X-Zero-Redirect');
            if (!parityAuthBypass && !!redirectPath && redirectPath !== currentPath) {
              window.location.href = redirectPath;
              res.headers.delete('X-Zero-Redirect');
            }
            return res;
          }),
      }),
    ],
  });

export const trpcClient = createAccountClient(null);
const accountClients = new Map<string, typeof trpcClient>();
const accountQueryClients = new Map<string, QueryClient>();
let currentCacheOwner: string | null = null;
const CacheOwnerContext = createContext<string | null>(null);
const ConnectionScopeContext = createContext<string | null>(null);
const MailListQueryContext = createContext<QueryClient | null>(null);

export const useConnectionScope = () => useContext(ConnectionScopeContext);
export function useMailListQueryClient() {
  const current = useQueryClient();
  return useContext(MailListQueryContext) ?? current;
}

export function getScopedTRPCClient(connectionId: string | null) {
  if (!connectionId) return trpcClient;
  let client = accountClients.get(connectionId);
  if (!client) {
    client = createAccountClient(connectionId);
    accountClients.set(connectionId, client);
  }
  return client;
}

export function getAccountQueryClient(connectionId: string) {
  const cacheKey = JSON.stringify([currentCacheOwner, connectionId]);
  let client = accountQueryClients.get(cacheKey);
  if (!client) {
    client = makeQueryClient(connectionId);
    accountQueryClients.set(cacheKey, client);
  }
  return client;
}

/** Raw message IDs and labels share an account cache; inbox identities stay in the parent cache. */
export function AccountQueryProvider({
  children,
  connectionId,
}: PropsWithChildren<{
  connectionId: string | null;
}>) {
  const trpc = useTRPC();
  const parentQueryClient = useQueryClient();
  const listQueryClient = useMailListQueryClient();
  const userId = useContext(CacheOwnerContext);
  const verifiedAccount = useRef<{ userId: string; connectionId: string } | null>(null);
  if (verifiedAccount.current?.userId !== userId) verifiedAccount.current = null;
  const ownershipOptions = trpc.connections.list.queryOptions(undefined, {
    enabled: !!connectionId && !!userId,
    staleTime: 60_000,
  });
  const connections = useQuery({
    ...ownershipOptions,
    queryKey: [...ownershipOptions.queryKey, { owner: userId }],
  });
  const queryClient = connectionId ? getAccountQueryClient(connectionId) : parentQueryClient;
  const owned = !!userId && connections.data?.connections.some((item) => item.id === connectionId);
  if (connectionId && owned) verifiedAccount.current = { userId: userId!, connectionId };
  if (connections.isSuccess && !owned) verifiedAccount.current = null;
  const retainedVerifiedAccount =
    !connections.isSuccess &&
    verifiedAccount.current?.connectionId === connectionId &&
    verifiedAccount.current?.userId === userId;
  if (connectionId && !owned && !retainedVerifiedAccount) {
    return (
      <div role="status" className="text-muted-foreground p-4 text-sm">
        {connections.isPending ? 'Loading account…' : 'This email account is unavailable.'}
      </div>
    );
  }
  return (
    <MailListQueryContext.Provider value={listQueryClient}>
      <ConnectionScopeContext.Provider value={connectionId}>
        <QueryClientProvider client={queryClient}>
          <TRPCProvider trpcClient={getScopedTRPCClient(connectionId)} queryClient={queryClient}>
            {children}
          </TRPCProvider>
        </QueryClientProvider>
      </ConnectionScopeContext.Provider>
    </MailListQueryContext.Provider>
  );
}

type TrpcHook = ReturnType<typeof useTRPC>;
export function QueryProvider({
  children,
  connectionId,
}: PropsWithChildren<{ connectionId: string | null }>) {
  const session = useSession();
  const confirmedOwner = useRef<string | null>(null);
  if (session.data?.user?.id) confirmedOwner.current = session.data.user.id;
  else if (!session.isPending && !session.error) confirmedOwner.current = null;
  const owner = confirmedOwner.current;
  currentCacheOwner = owner;

  return (
    <CacheOwnerContext.Provider value={owner}>
      <OwnerQueryProvider key={owner ?? 'anonymous'} owner={owner} connectionId={connectionId}>
        {children}
      </OwnerQueryProvider>
    </CacheOwnerContext.Provider>
  );
}

function OwnerQueryProvider({
  children,
  connectionId,
  owner,
}: PropsWithChildren<{
  connectionId: string | null;
  owner: string | null;
}>) {
  const persister = useMemo(
    () =>
      owner
        ? createIDBPersister(`zero-query-cache-user:${owner}:${connectionId ?? 'default'}`)
        : ({
            persistClient: async () => {},
            restoreClient: async () => undefined,
            removeClient: async () => {},
          } satisfies Persister),
    [connectionId, owner],
  );
  const queryClient = useMemo(() => makeQueryClient(connectionId), [connectionId]);
  useEffect(() => {
    // Old releases shared this cache between logins. Never restore it.
    void del('zero-query-cache-default').catch(() => {});
    return () => {
      void queryClient.cancelQueries();
      queryClient.clear();
      for (const [key, client] of accountQueryClients) {
        if (JSON.parse(key)[0] !== owner) continue;
        void client.cancelQueries();
        client.clear();
        accountQueryClients.delete(key);
      }
    };
  }, [owner, queryClient]);

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        buster: CACHE_BURST_KEY,
        maxAge: 1000 * 60 * 60 * 24, // 24 hours
      }}
      onSuccess={() => {
        // Cap restored thread caches at 3 pages so invalidation doesn't refetch
        // 20+ pages on every reconnect. Applies to BOTH the single-account
        // `listThreads` infinite query AND the hand-rolled `listThreadsMulti`
        // infinite query. Unified-view power users previously kept the full
        // N-page payload alive and paid the cost on every IDB restore.
        const trimPages = (data: InfiniteData<unknown> | undefined) => {
          if (!data) return data;
          return {
            pages: data.pages.slice(0, 3),
            pageParams: data.pageParams.slice(0, 3),
          };
        };
        queryClient.setQueriesData(
          {
            predicate: (query) => {
              const key = query.queryKey as unknown[];
              if (!Array.isArray(key) || !Array.isArray(key[0])) return false;
              const route = key[0] as unknown[];
              return (
                route[0] === 'mail' &&
                (route[1] === 'listThreads' || route[1] === 'listThreadsMulti')
              );
            },
          },
          trimPages as unknown as (
            data: InfiniteData<TrpcHook['mail']['listThreads']['~types']['output']> | undefined,
          ) => InfiniteData<TrpcHook['mail']['listThreads']['~types']['output']> | undefined,
        );
      }}
    >
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {children}
      </TRPCProvider>
    </PersistQueryClientProvider>
  );
}
