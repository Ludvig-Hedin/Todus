import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getScopedTRPCClient } from '@/providers/query-provider';
import { useConnections } from '@/hooks/use-connections';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { toast } from 'sonner';

const statusLabels = {
  pending: 'Waiting to send',
  sending: 'Sending',
  sent: 'Sent',
  cancelled: 'Cancelled',
  needs_review: 'Check delivery',
};

function AccountOutbox({ connectionId, email }: { connectionId: string; email: string }) {
  const client = getScopedTRPCClient(connectionId);
  const queryClient = useQueryClient();
  const queryKey = ['mail-deliveries', connectionId];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      client.mail.deliveries.query({ before: pageParam }, { signal }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.deliveries.some(
          (record) => record.status === 'pending' || record.status === 'sending',
        ),
      )
        ? 15_000
        : false,
  });
  const action = useMutation({
    mutationFn: async ({ messageId, cancel }: { messageId: string; cancel: boolean }) => {
      const result = cancel
        ? await client.mail.unsend.mutate({ messageId })
        : await client.mail.retryDelivery.mutate({ messageId });
      if (!result.success)
        throw new Error('error' in result ? result.error : 'The request failed.');
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (error) => toast.error(error.message),
  });
  const records = query.data?.pages.flatMap((page) => page.deliveries) ?? [];
  return (
    <section className="space-y-3" aria-label={`Outbox for ${email}`}>
      <h3 className="break-all text-sm font-medium">{email}</h3>
      {query.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          Loading sends…
        </p>
      )}
      {query.isError && (
        <div role="alert" className="text-sm">
          Send status could not be loaded.{' '}
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {query.isSuccess && !records.length && (
        <p className="text-muted-foreground text-sm">No sends recorded yet.</p>
      )}
      {records.map((record) => (
        <article key={record.messageId} className="space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 break-words text-sm font-medium">
              {record.subject || '(no subject)'}
            </p>
            <span className="text-muted-foreground text-xs">{statusLabels[record.status]}</span>
          </div>
          <p className="text-muted-foreground break-all text-xs">{record.recipients.join(', ')}</p>
          <p className="text-muted-foreground text-xs">
            {new Date(record.sendAt).toLocaleString()}
          </p>
          {record.status === 'needs_review' && (
            <p role="alert" className="text-sm">
              The provider did not confirm the result. Check Sent in this mailbox before sending
              another copy. Your saved draft may still be available.
            </p>
          )}
          {record.status === 'pending' && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate({ messageId: record.messageId, cancel: true })}
              >
                Cancel send
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={action.isPending}
                onClick={() => action.mutate({ messageId: record.messageId, cancel: false })}
              >
                Retry queue
              </Button>
            </div>
          )}
        </article>
      ))}
      {query.hasNextPage && (
        <Button
          size="sm"
          variant="outline"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Load more sends
        </Button>
      )}
    </section>
  );
}

export function OutboxDialog() {
  const [open, setOpen] = useState(false);
  const connections = useConnections();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          Outbox
        </Button>
      </DialogTrigger>
      <DialogContent
        showOverlay
        className="max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl space-y-5 overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>Outbox</DialogTitle>
          <DialogDescription>
            Check queued mail and delivery results. A queued email is only marked Sent after the
            provider confirms it.
          </DialogDescription>
        </DialogHeader>
        {connections.isError && <p role="alert">Accounts could not be loaded.</p>}
        {open &&
          connections.data?.connections.map((account) => (
            <AccountOutbox key={account.id} connectionId={account.id} email={account.email} />
          ))}
      </DialogContent>
    </Dialog>
  );
}
