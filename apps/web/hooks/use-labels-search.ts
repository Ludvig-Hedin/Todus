import { useActiveConnection } from './use-connections';
import { useCallback, useEffect, useMemo } from 'react';
import { parseAsString, useQueryStates } from 'nuqs';
import { toast } from 'sonner';

const useSearchLabels = () => {
  const [state, setState] = useQueryStates({ labels: parseAsString, labelAccount: parseAsString });
  const { data: activeConnection } = useActiveConnection();
  const rawLabels = useMemo(
    () =>
      state.labels
        ?.split(',')
        .map((label) => label.trim())
        .filter(Boolean) ?? [],
    [state.labels],
  );
  const labels = useMemo(
    () =>
      state.labelAccount ? rawLabels : rawLabels.filter((label) => !label.startsWith('Label_')),
    [rawLabels, state.labelAccount],
  );
  useEffect(() => {
    // Old URLs did not record who owned custom Gmail IDs. Do not guess after an account change.
    if (state.labelAccount || !rawLabels.some((label) => label.startsWith('Label_'))) return;
    const system = rawLabels.filter((label) => !label.startsWith('Label_'));
    void setState({ labels: system.length ? system.join(',') : null });
    toast.info('Choose the custom label again so its mailbox is known.', {
      id: 'label-owner-required',
    });
  }, [rawLabels, state.labelAccount, setState]);

  const setLabels = useCallback(
    (next: string[]) => {
      const retainsCustom = next.some(
        (label) => label.startsWith('Label_') && labels.includes(label),
      );
      const addsCustom = next.some(
        (label) => label.startsWith('Label_') && !labels.includes(label),
      );
      if (
        addsCustom &&
        retainsCustom &&
        state.labelAccount &&
        state.labelAccount !== activeConnection?.id
      ) {
        toast.info('Clear the old label filter before choosing a label from another mailbox.');
        return;
      }
      const source = retainsCustom ? state.labelAccount : activeConnection?.id;
      void setState({
        labels: next.length ? next.join(',') : null,
        labelAccount: next.length ? (source ?? null) : null,
      });
    },
    [setState, activeConnection?.id, labels, state.labelAccount],
  );

  return { labels, setLabels, labelSourceConnectionId: state.labelAccount ?? undefined };
};

export default useSearchLabels;
