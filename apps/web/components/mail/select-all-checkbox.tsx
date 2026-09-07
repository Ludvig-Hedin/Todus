import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useMailFilterScope } from '@/hooks/use-saved-mail-views';
import { getScopedTRPCClient } from '@/providers/query-provider';
import { useMail } from '@/components/mail/use-mail';
import { Checkbox } from '@/components/ui/checkbox';
import { useThreads } from '@/hooks/use-threads';
import { qualifyThreadId } from '@zero/shared';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

export default function SelectAllCheckbox({ className }: { className?: string }) {
  const [mail, setMail] = useMail();
  const [, loadedThreads] = useThreads();
  const scope = useMailFilterScope();
  const { folder, query, accountIds, labels, labelSourceConnectionId } = scope;

  const [isFetchingIds, setIsFetchingIds] = useState(false);
  const selectionScope = JSON.stringify([
    scope.saved.scopeKey,
    scope.ready,
    folder,
    query,
    accountIds,
    labels,
    labelSourceConnectionId,
  ]);
  const scopeRef = useRef(selectionScope);
  scopeRef.current = selectionScope;

  const checkboxRef = useRef<HTMLButtonElement>(null);

  const loadedIds = useMemo(() => loadedThreads.map((t) => t.id), [loadedThreads]);

  const isAllLoadedSelected = useMemo(() => {
    if (loadedIds.length === 0) return false;
    return loadedIds.every((id) => mail.bulkSelected.includes(id));
  }, [loadedIds, mail.bulkSelected]);

  const isIndeterminate = useMemo(() => {
    return mail.bulkSelected.length > 0 && !isAllLoadedSelected;
  }, [mail.bulkSelected.length, isAllLoadedSelected]);

  const fetchAllMatchingThreadIds = useCallback(async (): Promise<string[]> => {
    if (!scope.ready || !accountIds.length) throw new Error('No available mail view selected.');
    const ids = new Set<string>();
    for (const connectionId of accountIds) {
      const client = getScopedTRPCClient(connectionId);
      let cursor = '';
      const seen = new Set<string>();
      for (let count = 0; count < 200; count += 1) {
        if (scopeRef.current !== selectionScope) throw new Error('Inbox changed. Select again.');
        const page = await client.mail.listThreads.query({
          folder,
          q: query,
          maxResults: 500,
          cursor,
          labelIds: labels,
          labelSourceConnectionId,
        });
        page.threads.forEach((thread) =>
          ids.add(folder === 'draft' ? thread.id : qualifyThreadId(connectionId, thread.id)),
        );
        if (!page.nextPageToken) break;
        if (seen.has(page.nextPageToken) || count === 199) {
          throw new Error(
            'Could not select the complete mailbox. Narrow the filter and try again.',
          );
        }
        seen.add(page.nextPageToken);
        cursor = page.nextPageToken;
      }
    }
    return [...ids];
  }, [scope.ready, accountIds, folder, query, labels, labelSourceConnectionId, selectionScope]);

  const handleToggle = useCallback(() => {
    if (isFetchingIds || !scope.ready) return;

    if (mail.bulkSelected.length) {
      setMail((prev) => ({ ...prev, bulkSelected: [] }));
      return;
    }

    setMail((prev) => ({ ...prev, bulkSelected: loadedIds }));

    toast(
      `${loadedIds.length} conversation${loadedIds.length !== 1 ? 's' : ''} on this page selected.`,
      {
        action: {
          label: 'Select all conversations',
          onClick: async () => {
            try {
              setIsFetchingIds(true);
              const allIds = await fetchAllMatchingThreadIds();
              if (scopeRef.current !== selectionScope) return;
              setMail((prev) => ({ ...prev, bulkSelected: allIds }));
            } catch (err) {
              console.error(err);
              setIsFetchingIds(false);
              toast.error(
                err instanceof Error ? err.message : 'Failed to select all conversations',
              );
            } finally {
              setIsFetchingIds(false);
            }
          },
        },
      },
    );
  }, [
    scope.ready,
    isFetchingIds,
    mail.bulkSelected.length,
    loadedIds,
    fetchAllMatchingThreadIds,
    setMail,
    selectionScope,
  ]);

  useEffect(() => {
    scopeRef.current = selectionScope;
    setMail((previous) => ({ ...previous, bulkSelected: [] }));
    return () => {
      scopeRef.current = '';
    };
  }, [selectionScope, setMail]);

  return (
    <div className="flex items-center gap-2">
      <Checkbox
        ref={checkboxRef}
        disabled={isFetchingIds || !scope.ready}
        checked={isIndeterminate ? 'indeterminate' : isAllLoadedSelected}
        onCheckedChange={handleToggle}
        className={className}
        id="select-all"
      />
      <label
        htmlFor="select-all"
        className={cn(
          'text-muted-foreground flex h-10 cursor-pointer items-center text-xs font-medium transition-colors',
          isIndeterminate && 'text-primary',
        )}
      >
        Select all
      </label>
    </div>
  );
}
