import { AutoLabelPreviewStore } from './auto-label-preview-store';
import { afterEach, describe, expect, it, vi } from 'vitest';

function memoryStore() {
  const values = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => {
      values.set(key, value);
    },
    delete: async (key: string) => values.delete(key),
    transaction: <T>(work: (txn: unknown) => Promise<T>) => {
      const next = tail.then(() => work(storage));
      tail = next.catch(() => {});
      return next;
    },
  };
  return { store: new AutoLabelPreviewStore(storage as unknown as DurableObjectStorage), values };
}
const scope = { ownerId: 'owner', connectionId: 'account' };
const create = {
  ...scope,
  type: 'create' as const,
  rules: [{ name: 'Client', usecase: 'Client work' }],
  threadIds: ['abc', 'def'],
};
afterEach(() => vi.restoreAllMocks());

describe('reviewed label batch boundaries', () => {
  it('rejects other owners, competing claims and replacement during provider work', async () => {
    const { store } = memoryStore();
    const job = (await store.act(create))!;
    await expect(store.act({ ...scope, ownerId: 'other', type: 'get' })).rejects.toThrow(
      'different account',
    );
    const results = await Promise.allSettled(
      ['abc', 'def'].map((threadId) =>
        store.act({ ...scope, type: 'claim', jobId: job.id, threadId, retry: false }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await expect(store.act(create)).rejects.toThrow('still running');
  });

  it('requires explicit retry after interruption and rejects the old request result', async () => {
    let now = 1000000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { store } = memoryStore();
    const job = (await store.act(create))!;
    const claim = {
      ...scope,
      type: 'claim' as const,
      jobId: job.id,
      threadId: 'abc',
      retry: false,
    };
    const first = (await store.act(claim))!;
    now += 120001;
    await expect(store.act(claim)).rejects.toThrow('interrupted');
    const retry = (await store.act({ ...claim, retry: true }))!;
    await expect(
      store.act({
        ...scope,
        type: 'finish',
        jobId: job.id,
        token: first.claim!.token,
        result: { labels: ['Client'] },
      }),
    ).rejects.toThrow('expired');
    const ready = (await store.act({
      ...scope,
      type: 'finish',
      jobId: job.id,
      token: retry.claim!.token,
      result: { labels: ['Client'] },
    }))!;
    await expect(
      store.act({ ...scope, type: 'approve', jobId: job.id, threadIds: ['def'] }),
    ).rejects.toThrow('previewed');
    const approved = (await store.act({
      ...scope,
      type: 'approve',
      jobId: job.id,
      threadIds: ['abc'],
    }))!;
    expect(approved.rules).toEqual(ready.rules);
    expect(approved.items.map((item) => item.status)).toEqual(['queued', 'pending']);
  });

  it('stores long non-ASCII rule sets below each value limit and removes old parts', async () => {
    const { store, values } = memoryStore();
    const rules = Array.from({ length: 50 }, (_, index) => ({
      name: `Label ${index}`,
      usecase: '語'.repeat(2000),
    }));
    await store.act({ ...create, rules });
    expect((await store.act({ ...scope, type: 'get' }))?.rules).toEqual(rules);
    for (const [key, value] of values) {
      if (key.includes(':part:'))
        expect(new TextEncoder().encode(String(value)).length).toBeLessThan(128 * 1024);
    }
    await store.act(create);
    expect([...values.keys()].filter((key) => key.includes(':part:'))).toHaveLength(1);
  });
});
