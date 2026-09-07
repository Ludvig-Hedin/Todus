import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { Archive, MailCheck, MailOpen, Tags, Trash2 } from 'lucide-react';
import { useOptimisticActions } from '@/hooks/use-optimistic-actions';
import { optimisticActionsAtom } from '@/store/optimistic-updates';
import { AccountQueryProvider } from '@/providers/query-provider';
import { useConnections } from '@/hooks/use-connections';
import { useEffect, useRef, useState } from 'react';
import { parseThreadIdentity } from '@zero/shared';
import { Button } from '@/components/ui/button';
import { useLabels } from '@/hooks/use-labels';
import { useAtomValue, useStore } from 'jotai';
import { Link } from 'react-router';
import { toast } from 'sonner';

export function BulkMailToolbar({
  selectedIds,
  folder,
  scopeKey,
}: {
  selectedIds: string[];
  folder: string;
  scopeKey: string;
}) {
  const actions = useOptimisticActions();
  const optimistic = useAtomValue(optimisticActionsAtom);
  const store = useStore();
  const connections = useConnections();
  const { requestNavigation } = useReplyNavigation();
  const [preparing, setPreparing] = useState(false);
  const preflight = useRef(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const currentScope = JSON.stringify([scopeKey, folder, selectedIds]);
  const scopeRef = useRef(currentScope);
  scopeRef.current = currentScope;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const hasPending = (ids: string[]) =>
    Object.values(store.get(optimisticActionsAtom)).some((action) =>
      action.threadIds.some((id) => ids.includes(id)),
    );
  const pending = Object.values(optimistic).some((action) =>
    action.threadIds.some((id) => selectedIds.includes(id)),
  );
  let accountIds: string[] = [];
  let validIds = folder !== 'draft';
  try {
    const identities = selectedIds.map(parseThreadIdentity);
    validIds = validIds && identities.every((identity) => !!identity.connectionId);
    accountIds = [
      ...new Set(
        identities.flatMap((identity) => (identity.connectionId ? [identity.connectionId] : [])),
      ),
    ];
  } catch {
    validIds = false;
  }
  const ready =
    validIds &&
    !connections.isError &&
    connections.isSuccess &&
    accountIds.every((id) => connections.data.connections.some((account) => account.id === id));
  const busy = preparing || pending || !ready;
  const labelAccount =
    accountIds.length === 1
      ? connections.data?.connections.find((account) => account.id === accountIds[0])
      : undefined;

  const perform = async (action: (ids: string[]) => void, navigates = false) => {
    if (preflight.current || !ready || hasPending(selectedIds)) return;
    preflight.current = true;
    setPreparing(true);
    const ids = [...selectedIds];
    const commit = () => {
      if (!live.current || scopeRef.current !== currentScope || hasPending(ids)) return;
      action(ids);
      setLabelsOpen(false);
    };
    try {
      if (navigates) await requestNavigation(commit);
      else commit();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not start this action. Try again.',
      );
    } finally {
      preflight.current = false;
      if (live.current) setPreparing(false);
    }
  };

  if (folder === 'draft')
    return (
      <p className="text-muted-foreground text-xs">
        Open a draft to edit or discard it. These bulk actions apply to mail conversations.
      </p>
    );
  return (
    <div
      role="group"
      className="space-y-2"
      aria-label="Selected mail actions"
      aria-busy={preparing || pending}
    >
      <div className="flex flex-wrap gap-2">
        {['inbox', 'spam', 'bin'].includes(folder) && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void perform((ids) => actions.optimisticMoveThreadsTo(ids, folder, 'archive'), true)
            }
          >
            <Archive className="size-4" />
            Archive
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || folder === 'bin'}
          onClick={() => void perform((ids) => actions.optimisticDeleteThreads(ids, folder), true)}
        >
          <Trash2 className="size-4" />
          Trash
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void perform((ids) => actions.optimisticMarkAsRead(ids))}
        >
          <MailCheck className="size-4" />
          Mark read
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void perform((ids) => actions.optimisticMarkAsUnread(ids))}
        >
          <MailOpen className="size-4" />
          Mark unread
        </Button>
        <Popover open={labelsOpen} onOpenChange={setLabelsOpen}>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" disabled={busy}>
              <Tags className="size-4" />
              Labels
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] space-y-3">
            <p className="text-sm font-medium">Labels for {selectedIds.length} selected</p>
            {labelAccount ? (
              <AccountQueryProvider key={labelAccount.id} connectionId={labelAccount.id}>
                <BulkLabelPicker
                  accountEmail={labelAccount.email}
                  busy={busy}
                  onApply={(labelId, add) =>
                    void perform((ids) => actions.optimisticToggleLabel(ids, labelId, add))
                  }
                />
              </AccountQueryProvider>
            ) : (
              <p className="text-muted-foreground text-sm">
                Select mail from one account to add or remove its labels. Your selection includes{' '}
                {accountIds.length} accounts.
              </p>
            )}
          </PopoverContent>
        </Popover>
      </div>
      {(preparing || pending) && (
        <p role="status" className="text-muted-foreground text-xs">
          {preparing ? 'Preparing action…' : 'Change pending. Use Undo in the notice to cancel.'}
        </p>
      )}
      {connections.isError && (
        <Button
          size="sm"
          variant="outline"
          disabled={connections.isFetching}
          onClick={() => void connections.refetch()}
        >
          Retry accounts
        </Button>
      )}
      {!ready && (
        <p role="alert" className="text-muted-foreground text-xs">
          {connections.isPending
            ? 'Loading selected accounts…'
            : 'Selected mail is unavailable. Clear the selection and select again.'}
        </p>
      )}
    </div>
  );
}

function BulkLabelPicker({
  accountEmail,
  busy,
  onApply,
}: {
  accountEmail: string;
  busy: boolean;
  onApply: (labelId: string, add: boolean) => void;
}) {
  const labels = useLabels();
  const [labelId, setLabelId] = useState('');
  const validLabel = labels.userLabels.some((label) => label.id === labelId);
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground break-words text-xs">{accountEmail}</p>
      {labels.isPending ? (
        <p role="status" className="text-sm">
          Loading labels…
        </p>
      ) : labels.isError ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>Could not load labels.</p>
          <Button size="sm" variant="outline" onClick={() => void labels.refetch()}>
            Retry
          </Button>
        </div>
      ) : labels.userLabels.length ? (
        <>
          <Select value={labelId} onValueChange={setLabelId} disabled={busy}>
            <SelectTrigger aria-label="Label for selected mail">
              <SelectValue placeholder="Choose a label" />
            </SelectTrigger>
            <SelectContent>
              {labels.userLabels.map((label) => (
                <SelectItem key={label.id} value={label.id}>
                  {label.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || !validLabel} onClick={() => onApply(labelId, true)}>
              Add label
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !validLabel}
              onClick={() => onApply(labelId, false)}
            >
              Remove label
            </Button>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          No custom labels.{' '}
          <Link className="underline" to="/settings/labels">
            Manage labels
          </Link>
        </p>
      )}
    </div>
  );
}
