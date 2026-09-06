import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTRPC } from '@/providers/query-provider';
import { useBlocker } from 'react-router';
import type { JSONContent } from 'novel';

type Snapshot = { title: string; content?: JSONContent; contentText?: string };
type SaveStatus = 'saved' | 'saving' | 'error';

// Snapshots survive editor teardown. One mutation scope orders writes across route remounts.
export function useDocAutosave(id: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SaveStatus>('saved');
  const mounted = useRef(true);
  const { mutateAsync } = useMutation({
    ...trpc.docs.update.mutationOptions(),
    scope: { id: `doc-save:${id}` },
    onSuccess: (result) => {
      // Returning to this document must seed the editor from the acknowledged write.
      queryClient.setQueryData(trpc.docs.get.queryKey({ id }), result);
      void queryClient.invalidateQueries(trpc.docs.list.queryFilter());
      void queryClient.invalidateQueries(trpc.docs.search.queryFilter());
    },
  });
  const saveRef = useRef(mutateAsync);
  saveRef.current = mutateAsync;

  const queue = useMemo(() => {
    let pending: Snapshot | null = null;
    let active: Promise<boolean> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = (value: SaveStatus) => {
      if (mounted.current) setStatus(value);
    };
    const flush = (): Promise<boolean> => {
      clearTimeout(timer);
      if (active) return active;
      if (!pending) return Promise.resolve(true);
      report('saving');
      active = (async () => {
        while (pending) {
          const snapshot = pending;
          pending = null;
          try {
            await saveRef.current({ id, ...snapshot });
          } catch {
            // A newer full snapshot includes all edits from the failed write.
            pending ??= snapshot;
            report('error');
            return false;
          }
        }
        report('saved');
        return true;
      })().finally(() => {
        active = null;
      });
      return active;
    };
    return {
      flush,
      dirty: () => !!pending || !!active,
      schedule: (snapshot: Snapshot) => {
        pending = snapshot;
        report('saving');
        clearTimeout(timer);
        timer = setTimeout(() => {
          void flush();
        }, 1000);
      },
    };
  }, [id]);

  const blocker = useBlocker(() => queue.dirty());
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    // Keep the editor and its failed snapshot mounted if saving cannot finish.
    void queue.flush().then((saved) => {
      if (saved) blocker.proceed();
      else blocker.reset();
    });
  }, [blocker, queue]);

  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.dirty()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', beforeUnload);
      void queue.flush();
    };
  }, [queue]);

  return { status, schedule: queue.schedule, flush: queue.flush };
}
