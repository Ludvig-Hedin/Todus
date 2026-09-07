import { MailDeliveryStore, type DeliveryRecord } from './mail-delivery-store';
import { describe, expect, it, vi } from 'vitest';

function memoryStore() {
  const values = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => {
      values.set(key, value);
    },
    transaction: <T>(work: (txn: unknown) => Promise<T>) => {
      const next = tail.then(() => work(storage));
      tail = next.catch(() => {});
      return next;
    },
  };
  return { store: new MailDeliveryStore(storage as unknown as DurableObjectStorage), values };
}

const request = {
  messageId: 'operation',
  fingerprint: 'content',
  subject: 'Approval',
  recipients: ['recipient@example.test'],
  sendAt: 0,
  scheduleKey: null,
};

describe('durable mail delivery decisions', () => {
  it('allows only one provider call across concurrent queue deliveries', async () => {
    const { store } = memoryStore();
    await store.prepare(request);
    const provider = vi.fn().mockResolvedValue(undefined);
    await Promise.all([
      store.deliver('operation', 'content', provider),
      store.deliver('operation', 'content', provider),
    ]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await store.get('operation'))?.status).toBe('sent');
  });

  it('cancellation wins before reservation and never starts the provider', async () => {
    const { store } = memoryStore();
    await store.prepare(request);
    expect(await store.cancel('operation')).toEqual({ success: true });
    const provider = vi.fn();
    expect((await store.deliver('operation', 'content', provider)).status).toBe('cancelled');
    expect(provider).not.toHaveBeenCalled();
    expect((await store.cancel('missing')).success).toBe(false);
  });

  it('refuses cancellation after provider I/O starts', async () => {
    const { store } = memoryStore();
    await store.prepare(request);
    let finish!: () => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = store.deliver(
      'operation',
      'content',
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
          started();
        }),
    );
    await began;
    expect((await store.cancel('operation')).success).toBe(false);
    finish();
    expect((await pending).status).toBe('sent');
  });

  it('does not repeat a provider request whose result is uncertain', async () => {
    const { store } = memoryStore();
    await store.prepare(request);
    const provider = vi.fn().mockRejectedValue(new Error('response lost'));
    expect((await store.deliver('operation', 'content', provider)).status).toBe('needs_review');
    await store.deliver('operation', 'content', provider);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('never reclaims a send reservation after a process interruption', async () => {
    const { store, values } = memoryStore();
    const record = await store.prepare(request);
    values.set('delivery:operation', {
      ...record,
      status: 'sending',
      updatedAt: 0,
    } satisfies DeliveryRecord);
    const provider = vi.fn();
    expect((await store.get('operation'))?.status).toBe('needs_review');
    await store.deliver('operation', 'content', provider);
    expect(provider).not.toHaveBeenCalled();
  });

  it('refuses changed content or schedule under an accepted operation identity', async () => {
    const { store } = memoryStore();
    await store.prepare(request);
    await expect(store.prepare({ ...request, fingerprint: 'changed' })).rejects.toThrow(
      'different content',
    );
    await expect(store.prepare({ ...request, scheduleKey: 'tomorrow' })).rejects.toThrow(
      'different content',
    );
  });
});
