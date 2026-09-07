import {
  getAccountQueryClient,
  getScopedTRPCClient,
  useTRPC,
  useTRPCClient,
} from '@/providers/query-provider';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { backgroundQueueAtom, isThreadInBackgroundQueueAtom } from '@/store/backgroundQueue';
import type { IGetThreadResponse } from '../../server/src/lib/driver/types';
import { parseThreadIdentity, qualifyThreadId } from '@zero/shared';
import { useMailFilterScope } from '@/hooks/use-saved-mail-views';
import { useSession } from '@/lib/auth-client';
import { useAtom, useAtomValue } from 'jotai';
import { useSettings } from './use-settings';
import { useEffect, useMemo } from 'react';
import { useTheme } from 'next-themes';
import { useQueryState } from 'nuqs';

const THREAD_SUMMARY_STALE_TIME_MS = 1000 * 60 * 5;
const THREAD_DETAIL_STALE_TIME_MS = 1000 * 60 * 15;
const THREAD_PREFETCH_COUNT = 3;

export const useThreads = () => {
  const scope = useMailFilterScope();
  const { folder, query, labels, labelSourceConnectionId, singleConnectionId } = scope;
  const [backgroundQueue] = useAtom(backgroundQueueAtom);
  const isInQueue = useAtomValue(isThreadInBackgroundQueueAtom);
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  const [selectedThreadId] = useQueryState('threadId');
  const enabledIds = scope.accountIds;

  const isUnifiedView =
    !scope.saved.requested &&
    folder !== 'draft' &&
    enabledIds.length > 0 &&
    (enabledIds.length > 1 || enabledIds[0] !== singleConnectionId);
  const singleInput = { q: query, folder, labelIds: labels, labelSourceConnectionId };
  const singleOptions = trpc.mail.listThreads.infiniteQueryOptions(singleInput, {
    initialCursor: '',
    getNextPageParam: (lastPage) => lastPage?.nextPageToken ?? null,
    staleTime: THREAD_SUMMARY_STALE_TIME_MS,
    refetchOnMount: false,
    refetchOnReconnect: true,
    enabled: scope.ready && !isUnifiedView && !!singleConnectionId,
  });
  const singleConnectionQuery = useInfiniteQuery({
    ...singleOptions,
    queryKey: [
      ...singleOptions.queryKey,
      {
        connectionId: singleConnectionId,
        savedView: scope.saved.requested ? scope.saved.scopeKey : undefined,
      },
    ],
    queryFn: async ({ pageParam, signal }) => {
      if (!scope.ready || !singleConnectionId) throw new Error('Choose an available mail view.');
      const connectionId = singleConnectionId;
      const page = await getScopedTRPCClient(connectionId).mail.listThreads.query(
        {
          ...singleInput,
          cursor: typeof pageParam === 'string' ? pageParam : '',
        },
        { signal },
      );
      return {
        ...page,
        threads: page.threads.map((thread) => ({
          ...thread,
          id: folder === 'draft' ? thread.id : qualifyThreadId(connectionId, thread.id),
        })),
      };
    },
  });

  // Multi-connection mode: use listThreadsMulti endpoint
  const multiConnectionQuery = useInfiniteQuery({
    queryKey: [
      ['mail', 'listThreadsMulti'],
      {
        folder,
        q: query,
        labelIds: labels,
        labelSourceConnectionId,
        connectionIds: enabledIds,
        identityVersion: 1,
      },
    ],
    initialPageParam: {} as Record<string, string>,
    queryFn: async ({ pageParam, signal }) => {
      if (!scope.ready || !isUnifiedView) throw new Error('Choose an available mail view.');
      const page = await trpcClient.mail.listThreadsMulti.query(
        {
          folder,
          q: query,
          labelIds: labels,
          labelSourceConnectionId,
          connectionIds: enabledIds,
          cursors: pageParam as Record<string, string>,
        },
        { signal },
      );
      return {
        ...page,
        threads: page.threads.map((thread) => ({
          ...thread,
          id: qualifyThreadId(thread.connectionId, thread.id),
        })),
      };
    },
    getNextPageParam: (lastPage) => {
      // Server returns `__exhausted__` for each finished connection so the
      // next request doesn't restart that connection's pagination. Treat the
      // whole page as the last page when every cursor is exhausted.
      const next = lastPage.nextCursors ?? {};
      const entries = Object.entries(next);
      if (entries.length === 0) return undefined;
      const anyLive = entries.some(([, cursor]) => cursor !== '__exhausted__');
      return anyLive ? next : undefined;
    },
    staleTime: THREAD_SUMMARY_STALE_TIME_MS,
    refetchOnMount: false,
    refetchOnReconnect: true,
    enabled: isUnifiedView,
  });

  // Unified thread list regardless of mode
  const threads = useMemo(() => {
    if (!scope.ready) return [];
    if (isUnifiedView) {
      return multiConnectionQuery.data
        ? multiConnectionQuery.data.pages
            .flatMap((page) => page.threads)
            .filter(Boolean)
            .filter((e) => !isInQueue(`thread:${e.id}`))
        : [];
    }

    return singleConnectionQuery.data
      ? singleConnectionQuery.data.pages
          .flatMap((e) => e.threads)
          .filter(Boolean)
          .filter((e) => !isInQueue(`thread:${e.id}`))
      : [];
  }, [
    scope.ready,
    isUnifiedView,
    singleConnectionQuery.data,
    singleConnectionQuery.dataUpdatedAt,
    multiConnectionQuery.data,
    multiConnectionQuery.dataUpdatedAt,
    isInQueue,
    backgroundQueue,
  ]);

  // Combine query states for consistent API
  const activeQuery = isUnifiedView ? multiConnectionQuery : singleConnectionQuery;

  const isEmpty = useMemo(() => threads.length === 0, [threads]);
  const isReachingEnd = useMemo<boolean>(() => {
    if (isUnifiedView) {
      const lastPage = multiConnectionQuery.data?.pages[multiConnectionQuery.data.pages.length - 1];
      if (!lastPage?.nextCursors) return isEmpty || !multiConnectionQuery.data?.pages.length;
      const entries = Object.entries(lastPage.nextCursors);
      if (entries.length === 0) return true;
      // All exhausted = no more pages.
      const anyLive = entries.some(([, cursor]) => cursor !== '__exhausted__');
      return !anyLive;
    }
    // Single-account: explicitly coerce to boolean so consumers never receive
    // `undefined` from the early short-circuit.
    return Boolean(
      isEmpty ||
        (singleConnectionQuery.data &&
          !singleConnectionQuery.data.pages[singleConnectionQuery.data.pages.length - 1]
            ?.nextPageToken),
    );
  }, [isUnifiedView, isEmpty, multiConnectionQuery.data, singleConnectionQuery.data]);

  const loadMore = async () => {
    if (!scope.ready || activeQuery.isLoading || activeQuery.isFetching) return;
    if (isUnifiedView) {
      await multiConnectionQuery.fetchNextPage();
      return;
    }
    await singleConnectionQuery.fetchNextPage();
  };

  useEffect(() => {
    if (!threads.length || folder === 'draft') return;

    const selectedIndex = selectedThreadId
      ? threads.findIndex((thread) => thread.id === selectedThreadId)
      : -1;
    const startIndex = selectedIndex >= 0 ? selectedIndex : 0;
    const threadIdsToPrefetch = threads
      .slice(startIndex, startIndex + THREAD_PREFETCH_COUNT)
      .map((thread) => thread.id);

    threadIdsToPrefetch.forEach((threadId) => {
      const { connectionId } = parseThreadIdentity(threadId);
      const targetCache = connectionId ? getAccountQueryClient(connectionId) : queryClient;
      void targetCache.prefetchQuery({
        ...trpc.mail.get.queryOptions(
          { id: threadId },
          {
            staleTime: THREAD_DETAIL_STALE_TIME_MS,
          },
        ),
        queryFn: ({ signal }) =>
          getScopedTRPCClient(connectionId).mail.get.query({ id: threadId }, { signal }),
      });
    });
  }, [folder, queryClient, selectedThreadId, threads, trpc]);

  return [activeQuery, threads, isReachingEnd, loadMore] as const;
};

export const useThread = (threadId: string | null) => {
  const { data: session } = useSession();
  const [_threadId] = useQueryState('threadId');
  const id = threadId ? threadId : _threadId;
  const trpc = useTRPC();
  const { data: settings } = useSettings();
  const { theme: systemTheme } = useTheme();

  const threadQuery = useQuery(
    trpc.mail.get.queryOptions(
      {
        id: id!,
      },
      {
        enabled: !!id && !!session?.user?.id,
        staleTime: THREAD_DETAIL_STALE_TIME_MS,
        refetchOnMount: false,
      },
    ),
  );

  const { latestDraft, isGroupThread, finalData, latestMessage } = useMemo(() => {
    if (!threadQuery.data) {
      return {
        latestDraft: undefined,
        isGroupThread: false,
        finalData: undefined,
        latestMessage: undefined,
      };
    }

    const latestDraft = threadQuery.data.latest?.id
      ? threadQuery.data.messages.findLast((e) => e.isDraft)
      : undefined;

    const isGroupThread = threadQuery.data.latest?.id
      ? (() => {
          const totalRecipients = [
            ...(threadQuery.data.latest.to || []),
            ...(threadQuery.data.latest.cc || []),
            ...(threadQuery.data.latest.bcc || []),
          ].length;
          return totalRecipients > 1;
        })()
      : false;

    const nonDraftMessages = threadQuery.data.messages.filter((e) => !e.isDraft);
    const latestMessage = nonDraftMessages[nonDraftMessages.length - 1];

    const finalData: IGetThreadResponse = {
      ...threadQuery.data,
      messages: nonDraftMessages,
    };

    return { latestDraft, isGroupThread, finalData, latestMessage };
  }, [threadQuery.data]);

  const { mutateAsync: processEmailContent } = useMutation(
    trpc.mail.processEmailContent.mutationOptions(),
  );

  // Extract image loading condition to avoid duplication
  const shouldLoadImages = useMemo(() => {
    if (!settings?.settings || !latestMessage?.sender?.email) return false;

    return (
      settings.settings.externalImages ||
      settings.settings.trustedSenders?.includes(latestMessage.sender.email) ||
      false
    );
  }, [settings?.settings, latestMessage?.sender?.email]);

  // Prefetch query - intentionally unused, just for caching
  useQuery({
    queryKey: ['email-content', latestMessage?.id, shouldLoadImages, systemTheme],
    queryFn: async () => {
      if (!latestMessage?.decodedBody || !settings?.settings) return null;

      const userTheme =
        settings.settings.colorTheme === 'system' ? systemTheme : settings.settings.colorTheme;
      const theme = userTheme === 'dark' ? 'dark' : 'light';

      const result = await processEmailContent({
        html: latestMessage.decodedBody,
        shouldLoadImages,
        theme,
      });

      return {
        html: result.processedHtml,
        hasBlockedImages: result.hasBlockedImages,
      };
    },
    enabled: !!latestMessage?.decodedBody && !!settings?.settings,
    staleTime: 30 * 60 * 1000, // 30 minutes
    gcTime: 60 * 60 * 1000, // 1 hour
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });

  return { ...threadQuery, data: finalData, isGroupThread, latestDraft };
};
