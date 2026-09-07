import { mutateLabelsWithCorrections, type LabelMutationInput } from './label-corrections';
import type { MailManager } from './driver/types';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: {} }));
vi.mock('dormroom', () => ({ createClient: vi.fn() }));

type Action = {
  [Mode in LabelMutationInput['mode']]: Omit<
    Extract<LabelMutationInput, { mode: Mode }>,
    'ownerId' | 'connectionId' | 'threadId'
  >;
}[LabelMutationInput['mode']];

function fixture() {
  const values = new Map<string, boolean>();
  const storage = {
    get: async (keys: string[]) =>
      new Map(keys.filter((key) => values.has(key)).map((key) => [key, values.get(key)])),
    put: async (key: string, value: boolean) => {
      values.set(key, value);
    },
    delete: async (key: string) => values.delete(key),
    transaction: async <T>(work: (txn: unknown) => Promise<T>) => work(storage),
  };
  let labels = [{ id: 'Label_1', name: 'Clients', type: 'user' }];
  const modify = vi.fn().mockResolvedValue(undefined);
  const driver = {
    getUserLabels: async () => labels,
    modifyLabels: modify,
  } as unknown as MailManager;
  const refresh = vi.fn().mockResolvedValue(undefined);
  const run = (action: Action) =>
    mutateLabelsWithCorrections(
      storage as unknown as DurableObjectStorage,
      { ownerId: 'owner', connectionId: 'account', threadId: 'abc', ...action },
      driver,
      async () => {},
      refresh,
    );
  return {
    values,
    storage,
    modify,
    refresh,
    run,
    setLabels: (next: typeof labels) => {
      labels = next;
    },
  };
}

describe('explicit manual label corrections', () => {
  it('keeps provider IDs separate from lookalike custom names in either provider order', async () => {
    for (const reverse of [false, true]) {
      const f = fixture();
      const labels = [
        { id: 'Label_999', name: 'Label_1', type: 'user' },
        { id: 'Label_1', name: 'Clients', type: 'user' },
      ];
      f.setLabels(reverse ? labels.reverse() : labels);
      await f.run({ mode: 'manual', addLabels: [], removeLabels: ['Label_1'] });
      expect(f.modify).toHaveBeenLastCalledWith(['abc'], {
        addLabels: [],
        removeLabels: ['Label_1'],
      });
      expect((await f.run({ mode: 'automatic', names: ['Clients'] })).applied).toBe(false);
      await f.run({ mode: 'automatic', names: ['Label_1'] });
      expect(f.modify).toHaveBeenLastCalledWith(['abc'], {
        addLabels: ['Label_999'],
        removeLabels: [],
      });
    }
  });

  it('blocks future auto additions until the user explicitly adds the label', async () => {
    const f = fixture();
    await f.run({ mode: 'manual', addLabels: [], removeLabels: ['Label_1'] });
    expect(f.values.size).toBe(1);
    expect(await f.run({ mode: 'automatic', names: ['Clients'] })).toEqual({
      applied: false,
      added: 0,
    });
    expect(f.modify).toHaveBeenCalledTimes(1);
    await f.run({ mode: 'manual', addLabels: ['Label_1'], removeLabels: [] });
    expect(f.values.size).toBe(0);
    await f.run({ mode: 'automatic', names: ['Clients'] });
    expect(f.modify).toHaveBeenLastCalledWith(['abc'], {
      addLabels: ['Label_1'],
      removeLabels: [],
    });
  });

  it('does not record a rejected removal, and still refreshes after a correction write failure', async () => {
    const f = fixture();
    f.modify.mockRejectedValueOnce(new Error('Provider rejected change'));
    await expect(
      f.run({ mode: 'manual', addLabels: [], removeLabels: ['Label_1'] }),
    ).rejects.toThrow('Provider rejected');
    expect(f.values.size).toBe(0);
    vi.spyOn(f.storage, 'transaction').mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(
      f.run({ mode: 'manual', addLabels: [], removeLabels: ['Label_1'] }),
    ).rejects.toThrow('Gmail labels changed');
    expect(f.refresh).toHaveBeenCalledTimes(1);
  });

  it('follows the provider ID across rename and lets reviewed apply bypass it', async () => {
    const f = fixture();
    await f.run({ mode: 'manual', addLabels: [], removeLabels: ['Label_1'] });
    f.setLabels([{ id: 'Label_1', name: 'Projects', type: 'user' }]);
    expect((await f.run({ mode: 'automatic', names: ['Projects'] })).applied).toBe(false);
    await f.run({ mode: 'reviewed', names: ['Projects'], jobId: 'review', token: 'claim' });
    expect(f.values.size).toBe(1);
    f.setLabels([{ id: 'Label_2', name: 'Projects', type: 'user' }]);
    expect((await f.run({ mode: 'automatic', names: ['Projects'] })).applied).toBe(true);
  });
});
