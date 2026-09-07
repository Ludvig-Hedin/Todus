import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { useConnectionFilter } from '@/providers/connection-filter-provider';
import { useIsRestoring, useQuery } from '@tanstack/react-query';
import { useSearchValue } from '@/hooks/use-search-value';
import type { SavedMailView } from '@zero/server/schemas';
import useSearchLabels from '@/hooks/use-labels-search';
import { useLocation, useParams } from 'react-router';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import { useSession } from '@/lib/auth-client';
import { useQueryState } from 'nuqs';

type FreshMailViewData = {
  settings: NonNullable<ReturnType<typeof useSettings>['data']>;
  connections: NonNullable<ReturnType<typeof useConnections>['data']>;
};
const SavedMailViewsContext = createContext<{
  settings: ReturnType<typeof useSettings>;
  connections: ReturnType<typeof useConnections>;
  ready: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<FreshMailViewData>;
} | null>(null);

// One reader owns freshness for every row, toolbar, manager and realtime consumer.
export function SavedMailViewsProvider({ children }: PropsWithChildren) {
  const { data: session } = useSession();
  const ownerId = session?.user.id ?? null;
  const settings = useSettings({ freshOnMount: true });
  const trpc = useTRPC();
  const connections = useQuery(
    trpc.connections.list.queryOptions(undefined, {
      enabled: !!ownerId,
      refetchOnMount: 'always',
    }),
  );
  const restoring = useIsRestoring();
  const [requestedId] = useQueryState('savedView');
  const { pathname } = useLocation();
  const requested = /^\/mail\/(inbox|archive|sent|snoozed|spam|bin)\/?$/.test(pathname)
    ? requestedId
    : null;
  const key = JSON.stringify([ownerId, requested, requested ? pathname : null]);
  const currentKey = useRef(key);
  currentKey.current = key;
  const generation = useRef(0);
  const [fresh, setFresh] = useState<{
    key: string;
    status: 'pending' | 'ready' | 'error';
    error?: string;
  } | null>(null);
  const refresh = useCallback(async (): Promise<FreshMailViewData> => {
    if (!ownerId) throw new Error('Sign in to load saved views.');
    const attempt = ++generation.current;
    setFresh({ key, status: 'pending' });
    try {
      // Join automatic mount reads instead of cancelling and restarting them.
      const [nextSettings, nextConnections] = await Promise.all([
        settings.refetch({ cancelRefetch: false }),
        connections.refetch({ cancelRefetch: false }),
      ]);
      if (currentKey.current !== key || generation.current !== attempt) {
        throw new Error('The mail view changed. Open Saved views again.');
      }
      if (
        !nextSettings.isSuccess ||
        !nextConnections.isSuccess ||
        nextSettings.data.settingsReadError
      ) {
        throw new Error(
          nextSettings.data?.settingsReadError ||
            'Could not load fresh saved views and accounts. Retry to continue.',
        );
      }
      setFresh({ key, status: 'ready' });
      return { settings: nextSettings.data, connections: nextConnections.data };
    } catch (cause) {
      if (currentKey.current === key && generation.current === attempt) {
        setFresh({
          key,
          status: 'error',
          error: cause instanceof Error ? cause.message : 'Could not load saved views.',
        });
      }
      throw cause;
    }
  }, [key, ownerId, settings.refetch, connections.refetch]);
  useEffect(() => {
    if (!ownerId || restoring) return;
    void refresh().catch(() => undefined);
  }, [ownerId, restoring, refresh]);
  useEffect(() => {
    currentKey.current = key;
    return () => {
      currentKey.current = '';
      generation.current += 1;
    };
  }, []);
  // New query subscribers may refetch. Keep an accepted view until data or ownership changes.
  const error =
    fresh?.key === key && fresh.status !== 'pending' && !restoring
      ? fresh.error ||
        (settings.isError || connections.isError || settings.data?.settingsReadError
          ? 'Could not load fresh saved views and accounts. Retry to continue.'
          : null)
      : null;
  const ready =
    !!ownerId &&
    fresh?.key === key &&
    fresh.status === 'ready' &&
    !error &&
    !restoring &&
    settings.isSuccess &&
    settings.isFetchedAfterMount &&
    connections.isSuccess &&
    connections.isFetchedAfterMount;
  return createElement(
    SavedMailViewsContext.Provider,
    {
      value: {
        settings,
        connections,
        ready,
        loading: !!ownerId && !ready && !error,
        error,
        refresh,
      },
    },
    children,
  );
}

export function useSavedMailViews() {
  const { data: session } = useSession();
  const shared = useContext(SavedMailViewsContext);
  if (!shared) throw new Error('Saved mail views require their shared provider.');
  const { settings, connections } = shared;
  const [requestedId, setRequestedId] = useQueryState('savedView');
  const { pathname } = useLocation();
  const { folder: routeFolder } = useParams<{ folder: string }>();
  const folder =
    pathname.match(
      /^\/mail\/(inbox|archive|sent|snoozed|spam|bin|draft|unread|starred|important)\/?$/,
    )?.[1] ??
    routeFolder ??
    'inbox';
  const requested = /^\/mail\/(inbox|archive|sent|snoozed|spam|bin)\/?$/.test(pathname)
    ? requestedId
    : null;
  const views = shared.ready ? (settings.data?.settings.savedMailViews ?? []) : [];
  const candidate = views.find((view) => view.id === requested);
  const ownedIds = new Set(connections.data?.connections.map((item) => item.id) ?? []);
  const loading = !!requested && shared.loading;
  const resolutionError = !!shared.error;
  const available =
    shared.ready &&
    !resolutionError &&
    !!session?.user.id &&
    !!candidate &&
    candidate.folder === folder &&
    connections.data?.connections.some(
      (item) => item.id === candidate.connectionId && item.providerId === 'google',
    ) &&
    (!candidate.labelSourceConnectionId || ownedIds.has(candidate.labelSourceConnectionId)) &&
    (!candidate.labelIds.some((id) => id.startsWith('Label_')) ||
      !!candidate.labelSourceConnectionId) &&
    (candidate.folder === 'inbox' || candidate.labelIds.length === 0);
  const active: SavedMailView | null = requested && !loading && available ? candidate! : null;
  const error =
    requested && !loading && !active
      ? shared.error || 'This saved view is unavailable. Check its mailbox or clear the view.'
      : null;
  return {
    views,
    active,
    requested,
    requestedId,
    setRequestedId,
    loading,
    error,
    freshReady: shared.ready,
    refreshing: shared.loading,
    refreshError: shared.error,
    refresh: shared.refresh,
    settings,
    connections,
    ownerId: session?.user.id ?? null,
    scopeKey: JSON.stringify([
      session?.user.id,
      requested,
      candidate ?? null,
      available,
      resolutionError,
    ]),
  };
}

// Lists and select-all must resolve the same saved definition before querying a mailbox.
export function useMailFilterScope() {
  const saved = useSavedMailViews();
  const { pathname } = useLocation();
  const { folder: routeFolder } = useParams<{ folder: string }>();
  const folder =
    pathname.match(
      /^\/mail\/(inbox|archive|sent|snoozed|spam|bin|draft|unread|starred|important)\/?$/,
    )?.[1] ??
    routeFolder ??
    'inbox';
  const [{ value: query }] = useSearchValue();
  const { labels, labelSourceConnectionId } = useSearchLabels();
  const { enabledConnectionIds } = useConnectionFilter();
  const { data: activeConnection } = useActiveConnection();
  const ready = !saved.requested || !!saved.active;
  const accountIds = saved.requested
    ? saved.active
      ? [saved.active.connectionId]
      : []
    : folder === 'draft'
      ? activeConnection
        ? [activeConnection.id]
        : []
      : [...enabledConnectionIds].sort();
  return {
    saved,
    ready,
    accountIds,
    folder: saved.active?.folder ?? folder,
    query: saved.requested ? (saved.active?.query ?? '') : query,
    labels: saved.requested ? (saved.active?.labelIds ?? []) : labels,
    labelSourceConnectionId: saved.requested
      ? saved.active?.labelSourceConnectionId
      : labelSourceConnectionId,
    singleConnectionId: saved.requested ? saved.active?.connectionId : activeConnection?.id,
  };
}
