import { useTRPC, useTRPCClient } from '@/providers/query-provider';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { parseThreadIdentity } from '@zero/shared';
import { useQuery } from '@tanstack/react-query';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Job = NonNullable<Outputs['brain']['labelPreviewStatus']>;
type Rule = Outputs['brain']['getLabels'][number];

/** A closed panel stops scheduling work. The server keeps the reviewed batch for 24 hours. */
export function AutoLabelPreview({
  active,
  rules,
  accountId,
  selectedThreads,
}: {
  active: RefObject<boolean>;
  rules: Rule[];
  accountId: string;
  selectedThreads: string[];
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const [job, setJob] = useState<Job | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const live = useRef(true);
  const working = useRef(false);
  const continueWork = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [approved, setApproved] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');
  const [query, setQuery] = useState('in:anywhere');
  const [cursors, setCursors] = useState<string[]>(['']);
  const candidates = useQuery(
    trpc.mail.listThreads.queryOptions({
      folder: '',
      q: query,
      cursor: cursors.at(-1),
      maxResults: 20,
    }),
  );
  const selection = selectedThreads.flatMap((value) => {
    try {
      const identity = parseThreadIdentity(value);
      return identity.connectionId && identity.connectionId !== accountId
        ? []
        : [identity.threadId];
    } catch {
      return [];
    }
  });
  const ignored = selectedThreads.length - selection.length;
  const expired = !!job && job.expiresAt <= Date.now();
  const progressItems =
    job?.items.filter(
      (item) =>
        !job.approved || ['queued', 'applying', 'applied', 'apply_error'].includes(item.status),
    ) ?? [];
  const completedCount = progressItems.filter((item) =>
    job?.approved ? item.status === 'applied' : item.status === 'ready',
  ).length;

  const reload = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await client.brain.labelPreviewStatus.query();
      if (live.current) {
        setJob(result);
        setLoaded(true);
        setApproved([]);
      }
    } catch (err) {
      if (live.current) setError(err instanceof Error ? err.message : 'Could not load the batch.');
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  };
  useEffect(() => {
    live.current = true;
    void reload();
    return () => {
      live.current = false;
      continueWork.current = false;
    };
  }, [client]);

  const run = async (start: Job, retryThread?: string) => {
    if (working.current || !active.current) return;
    working.current = true;
    continueWork.current = true;
    setBusy(true);
    setRunning(true);
    setError(null);
    let current = start;
    try {
      while (live.current && continueWork.current && active.current) {
        const threadId =
          retryThread ??
          current.items.find((item) => item.status === (current.approved ? 'queued' : 'pending'))
            ?.threadId;
        if (!threadId) break;
        const result = await client.brain.stepLabelPreview.mutate({
          jobId: current.id,
          id: threadId,
          retry: !!retryThread,
        });
        retryThread = undefined;
        if (!result) throw new Error('The batch is unavailable. Reload its status.');
        current = result;
        if (!live.current) break;
        setJob(result);
        if (result.items.some((item) => item.threadId === threadId && item.error)) break;
      }
    } catch (err) {
      if (live.current)
        setError(
          err instanceof Error
            ? err.message
            : 'This request failed. Reload the batch before retrying.',
        );
    } finally {
      working.current = false;
      continueWork.current = false;
      if (live.current) {
        setBusy(false);
        setRunning(false);
      }
    }
  };
  const create = async () => {
    if (working.current || !selected.length) return;
    working.current = true;
    setBusy(true);
    setError(null);
    let result: Job | null = null;
    try {
      result = await client.brain.createLabelPreview.mutate({
        rules: rules.map(({ name, usecase }) => ({ name, usecase })),
        ids: selected,
      });
      if (live.current) {
        setJob(result);
        setApproved([]);
      }
    } catch (err) {
      if (live.current)
        setError(err instanceof Error ? err.message : 'Could not start the preview.');
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
    if (result && live.current && active.current) await run(result);
  };
  const apply = async () => {
    if (!job || working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    let result: Job | null = null;
    try {
      result = await client.brain.approveLabelPreview.mutate({ jobId: job.id, ids: approved });
      if (live.current) setJob(result);
    } catch (err) {
      if (live.current)
        setError(err instanceof Error ? err.message : 'Could not approve this batch.');
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
    if (result && live.current && active.current) await run(result);
  };
  const toggle = (id: string, values: string[], update: (next: string[]) => void) =>
    update(values.includes(id) ? values.filter((value) => value !== id) : [...values, id]);

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground text-xs">
        Preview uses the rules in this dialog without saving them. Apply uses only the rules and
        labels in the reviewed batch. Inbox and existing labels stay in place.
      </p>
      <p className="text-muted-foreground text-xs">
        Keep this panel open to process a batch. Pause or close it to stop after the current item.
        Reopen it to resume within 24 hours. AI previews use your account's existing AI service.
      </p>
      {error && (
        <p role="alert" className="text-destructive break-words">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void reload()}>
          {busy && !running ? 'Loading…' : 'Reload batch status'}
        </Button>
        {running && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              continueWork.current = false;
              setRunning(false);
            }}
          >
            Pause after this item
          </Button>
        )}
      </div>
      {job && (
        <section aria-label="Reviewed batch" className="space-y-3 rounded-lg border p-3">
          <p className="font-medium">
            {job.approved ? 'Apply progress' : 'Preview results'}: {completedCount} of{' '}
            {progressItems.length}
          </p>
          <details className="text-xs">
            <summary className="cursor-pointer">Rules used for this batch</summary>
            <ul className="mt-2 space-y-2">
              {job.rules.map((rule) => (
                <li key={rule.name}>
                  <strong>{rule.name}</strong>: {rule.usecase}
                </li>
              ))}
            </ul>
          </details>
          {expired && (
            <p role="alert">This preview expired. Choose threads below and start a new batch.</p>
          )}
          {job.running && (
            <p role="status" className="text-muted-foreground text-xs">
              {job.running.until > Date.now()
                ? 'An item is in progress. Reload its status if this panel was reopened.'
                : 'An item was interrupted. Retry it below. An earlier apply may already have added its labels.'}
            </p>
          )}
          <div className="space-y-2">
            {job.items.map((item) => (
              <div key={item.threadId} className="bg-muted/40 space-y-1 rounded-md p-2">
                <label className="flex items-start gap-2">
                  {!job.approved && item.status === 'ready' && !!item.labels?.length && (
                    <input
                      type="checkbox"
                      className="mt-1 shrink-0"
                      checked={approved.includes(item.threadId)}
                      disabled={busy || expired}
                      onChange={() => toggle(item.threadId, approved, setApproved)}
                    />
                  )}
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{item.subject || 'Thread ' + item.threadId}</span>
                    {item.sender && (
                      <span className="text-muted-foreground block text-xs">{item.sender}</span>
                    )}
                  </span>
                </label>
                {item.excerpt && (
                  <p className="text-muted-foreground line-clamp-2 break-words text-xs">
                    {item.excerpt}
                  </p>
                )}
                <p className="break-words text-xs">
                  {job.approved &&
                  !['queued', 'applying', 'applied', 'apply_error'].includes(item.status)
                    ? 'Not selected for apply'
                    : item.status === 'pending'
                      ? 'Waiting for preview'
                      : item.status === 'queued'
                        ? 'Waiting to apply'
                        : item.status === 'previewing'
                          ? 'Preview in progress'
                          : item.status === 'applying'
                            ? 'Apply in progress'
                            : item.status === 'applied'
                              ? `Applied: ${item.labels?.join(', ')}`
                              : item.labels?.length
                                ? `Suggested: ${item.labels.join(', ')}`
                                : item.status === 'ready'
                                  ? 'No matching labels'
                                  : 'Failed'}
                </p>
                {item.error && (
                  <p role="alert" className="text-destructive break-words text-xs">
                    {item.error}
                  </p>
                )}
                {(job.approved
                  ? ['apply_error', 'applying']
                  : ['preview_error', 'previewing']
                ).includes(item.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || expired || !!(job.running && job.running.until > Date.now())}
                    onClick={() => void run(job, item.threadId)}
                  >
                    Retry this item
                  </Button>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {!expired &&
              !job.running &&
              job.items.some((item) => item.status === (job.approved ? 'queued' : 'pending')) && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(job)}>
                  Resume {job.approved ? 'applying' : 'preview'}
                </Button>
              )}
            {!job.approved && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || expired}
                  onClick={() =>
                    setApproved(
                      job.items
                        .filter((item) => item.status === 'ready' && item.labels?.length)
                        .map((item) => item.threadId),
                    )
                  }
                >
                  Select all matches
                </Button>
                <Button
                  size="sm"
                  disabled={busy || expired || !!job.running || !approved.length}
                  onClick={() => void apply()}
                >
                  Apply shown labels to {approved.length} selected
                </Button>
              </>
            )}
          </div>
        </section>
      )}
      <section aria-label="Choose past mail" className="space-y-3 border-t pt-3">
        <p className="font-medium">Choose up to 20 threads per batch</p>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (after && before && after >= before) {
              setError('The start date must be before the end date.');
              return;
            }
            setError(null);
            setCursors(['']);
            setQuery(
              [
                'in:anywhere',
                search.trim(),
                after ? `after:${after}` : '',
                before ? `before:${before}` : '',
              ]
                .filter(Boolean)
                .join(' '),
            );
          }}
        >
          <Input
            aria-label="Search past mail"
            placeholder="Gmail search, e.g. from:client@example.com"
            value={search}
            maxLength={500}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0 text-xs">
              After
              <Input
                type="date"
                value={after}
                onChange={(event) => setAfter(event.target.value)}
                className="min-w-0"
              />
            </label>
            <label className="min-w-0 text-xs">
              Before (excluded)
              <Input
                type="date"
                value={before}
                onChange={(event) => setBefore(event.target.value)}
                className="min-w-0"
              />
            </label>
          </div>
          <Button size="sm" variant="outline" type="submit">
            Search past mail
          </Button>
        </form>
        {!!selectedThreads.length && (
          <div className="space-y-1">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !selection.length || selection.length > 20}
              onClick={() => setSelected([...new Set(selection)])}
            >
              Use {selection.length} selected threads from this account
            </Button>
            {!!ignored && (
              <p className="text-muted-foreground text-xs">
                {ignored} selected threads belong to other accounts and are not included.
              </p>
            )}
            {selection.length > 20 && (
              <p className="text-muted-foreground text-xs">
                Your selection exceeds 20. Choose a smaller set below.
              </p>
            )}
          </div>
        )}
        {candidates.isFetching && <p role="status">Loading mail…</p>}
        {candidates.isError && (
          <p role="alert">
            Could not load this page.{' '}
            <Button size="sm" variant="link" onClick={() => void candidates.refetch()}>
              Retry
            </Button>
          </p>
        )}
        {!candidates.isFetching && !candidates.isError && !candidates.data?.threads.length && (
          <p className="text-muted-foreground">No threads match. Change the search or dates.</p>
        )}
        <div className="max-h-52 space-y-1 overflow-y-auto">
          {candidates.data?.threads.map((thread) => (
            <label
              key={thread.id}
              className="hover:bg-muted/50 flex cursor-pointer items-start gap-2 rounded-md p-2"
            >
              <input
                type="checkbox"
                className="mt-1 shrink-0"
                checked={selected.includes(thread.id)}
                disabled={busy || (!selected.includes(thread.id) && selected.length >= 20)}
                onChange={() => toggle(thread.id, selected, setSelected)}
              />
              <span className="min-w-0 break-words">
                <span className="block">{thread.latestSubject || 'Thread ' + thread.id}</span>
                <span className="text-muted-foreground text-xs">{thread.latestSender?.email}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={candidates.isFetching || cursors.length <= 1}
            onClick={() => setCursors((current) => current.slice(0, -1))}
          >
            Previous page
          </Button>
          <span className="text-muted-foreground text-xs">
            Page {cursors.length}, up to 20 threads
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={candidates.isFetching || !candidates.data?.nextPageToken}
            onClick={() => setCursors((current) => [...current, candidates.data!.nextPageToken!])}
          >
            Next page
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={
              !loaded ||
              busy ||
              !selected.length ||
              !!(job?.running && job.running.until > Date.now())
            }
            onClick={() => void create()}
          >
            {job ? 'Replace batch and preview' : 'Preview'} {selected.length} selected
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !selected.length}
            onClick={() => setSelected([])}
          >
            Clear selection
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">
          A new batch replaces this account's previous preview. Applied labels stay on the messages.
        </p>
      </section>
    </div>
  );
}
