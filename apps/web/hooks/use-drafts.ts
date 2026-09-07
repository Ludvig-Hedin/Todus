import { useTRPCClient } from '@/providers/query-provider';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '@/lib/auth-client';
import type { Outputs } from '@zero/server/trpc';

type DraftLoad = {
  key: object;
  data?: Outputs['drafts']['get'];
  error?: Error;
  pending: boolean;
};

// Editors need a fresh provider copy once per session, never a cached draft from another client.
export const useDraft = (
  id: string | null,
  { enabled = true, sessionKey = 0 }: { enabled?: boolean; sessionKey?: string | number } = {},
) => {
  const { data: session } = useSession();
  const client = useTRPCClient();
  const canLoad = enabled && !!id && !!session?.user?.id;
  const key = useMemo(() => ({}), [id, sessionKey, enabled, client, session?.user?.id]);
  const currentKeyRef = useRef(key);
  currentKeyRef.current = key;
  const requestRef = useRef<AbortController | null>(null);
  const [load, setLoad] = useState<DraftLoad>();

  const refetch = useCallback(async () => {
    requestRef.current?.abort();
    if (!canLoad || !id) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setLoad({ key, pending: true });
    const isCurrent = () =>
      !controller.signal.aborted &&
      requestRef.current === controller &&
      currentKeyRef.current === key;
    try {
      const data = await client.drafts.get.query({ id }, { signal: controller.signal });
      if (isCurrent()) setLoad({ key, data, pending: false });
    } catch (error) {
      if (isCurrent()) {
        setLoad({
          key,
          error: error instanceof Error ? error : new Error('Could not load this draft.'),
          pending: false,
        });
      }
    }
  }, [canLoad, id, client, key]);

  useEffect(() => {
    void refetch();
    return () => requestRef.current?.abort();
  }, [refetch]);

  // Hide old data during render, before the next session's effect starts its request.
  const current = canLoad && load?.key === key ? load : undefined;
  const isFetching = canLoad && (!current || current.pending);
  return {
    data: current?.data,
    error: current?.error ?? null,
    isError: !!current?.error,
    isLoading: isFetching,
    isFetching,
    refetch,
  };
};
