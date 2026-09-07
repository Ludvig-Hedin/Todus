import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import { useActiveConnection, useConnections } from '@/hooks/use-connections';
import { useConnectionFilter } from '@/providers/connection-filter-provider';
import { useDoState, type State } from '@/components/mail/use-do-state';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { getAccountQueryClient } from '@/providers/query-provider';
import { useSavedMailViews } from '@/hooks/use-saved-mail-views';
import { IncomingMessageType } from '@/components/party';
import { parseThreadIdentity } from '@zero/shared';
import { useSession } from '@/lib/auth-client';
import { useAgent } from 'agents/react';

type MailAgent = ReturnType<typeof useAgent<unknown>>;
type RegisteredAgent = { ownerId: string; connectionId: string; agent: MailAgent };
const MailAgentContext = createContext<RegisteredAgent | null>(null);
export const useMailAgent = () => useContext(MailAgentContext);
const emptyState: State = {
  isSyncing: false,
  syncingFolders: [],
  storageSize: 0,
  counts: [],
  shards: 0,
};
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

// The shell owns each socket once. Chat subscribes to the same socket only while visible.
export function MailRealtimeProvider({ children }: PropsWithChildren) {
  const { data: session } = useSession();
  const { data: connections } = useConnections();
  const { data: activeConnection } = useActiveConnection();
  const { enabledConnectionIds } = useConnectionFilter();
  const savedView = useSavedMailViews();
  const [, setDoState] = useDoState();
  const [agents, setAgents] = useState<RegisteredAgent[]>([]);
  const ownerId = session?.user.id ?? null;
  const ownedIds = new Set(connections?.connections.map((item) => item.id) ?? []);
  const connectionIds = [
    ...new Set([...enabledConnectionIds, activeConnection?.id, savedView.active?.connectionId]),
  ]
    .filter((id): id is string => !!ownerId && !!id && ownedIds.has(id))
    .sort();
  const current = useRef({ ownerId, connectionIds, defaultId: activeConnection?.id });
  current.current = { ownerId, connectionIds, defaultId: activeConnection?.id };
  const isCurrent = useCallback(
    (owner: string, connectionId: string) =>
      current.current.ownerId === owner && current.current.connectionIds.includes(connectionId),
    [],
  );
  const isDefault = useCallback(
    (connectionId: string) => current.current.defaultId === connectionId,
    [],
  );
  const register = useCallback((entry: RegisteredAgent) => {
    setAgents((value) => [
      ...value.filter((item) => item.connectionId !== entry.connectionId),
      entry,
    ]);
    return () => setAgents((value) => value.filter((item) => item !== entry));
  }, []);
  useEffect(() => {
    setDoState(emptyState);
  }, [ownerId, activeConnection?.id, setDoState]);
  const activeAgent =
    agents.find(
      (item) =>
        item.ownerId === ownerId &&
        item.connectionId === activeConnection?.id &&
        connectionIds.includes(item.connectionId),
    ) ?? null;
  return (
    <MailAgentContext.Provider value={activeAgent}>
      {ownerId &&
        connectionIds.map((connectionId) => (
          <MailAccountSocket
            key={`${ownerId}:${connectionId}`}
            ownerId={ownerId}
            connectionId={connectionId}
            register={register}
            isCurrent={isCurrent}
            isDefault={isDefault}
          />
        ))}
      {children}
    </MailAgentContext.Provider>
  );
}

function MailAccountSocket({
  ownerId,
  connectionId,
  register,
  isCurrent,
  isDefault,
}: {
  ownerId: string;
  connectionId: string;
  register: (entry: RegisteredAgent) => () => void;
  isCurrent: (ownerId: string, connectionId: string) => boolean;
  isDefault: (connectionId: string) => boolean;
}) {
  const rootClient = useQueryClient();
  const [, setDoState] = useDoState();
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef({
    ids: new Set<string>(),
    lists: false,
    allThreads: false,
    labels: false,
  });
  const valid = useCallback(
    () => mounted.current && isCurrent(ownerId, connectionId),
    [ownerId, connectionId, isCurrent],
  );
  const flush = useCallback(() => {
    timer.current = null;
    if (!valid()) return;
    const changed = pending.current;
    pending.current = { ids: new Set(), lists: false, allThreads: false, labels: false };
    const matches = (key: QueryKey, scoped: boolean) => {
      const route = Array.isArray(key[0]) ? key[0] : [];
      const meta = record(key[1]);
      const input = record(meta?.input) ?? meta;
      if (route[0] === 'labels') return changed.labels && (scoped || isDefault(connectionId));
      if (route[0] === 'drafts') return changed.lists && (scoped || isDefault(connectionId));
      if (route[0] !== 'mail') return false;
      if (route[1] === 'get') {
        if (typeof input?.id !== 'string') return false;
        try {
          const identity = parseThreadIdentity(input.id);
          const accountMatches = identity.connectionId
            ? identity.connectionId === connectionId
            : scoped || isDefault(connectionId);
          return accountMatches && (changed.allThreads || changed.ids.has(identity.threadId));
        } catch {
          return false;
        }
      }
      if (!changed.lists) return false;
      if (route[1] === 'listThreadsMulti') {
        return Array.isArray(input?.connectionIds) && input.connectionIds.includes(connectionId);
      }
      if (route[1] !== 'listThreads') return false;
      const pinnedAccount = key
        .map(record)
        .find((part) => typeof part?.connectionId === 'string')?.connectionId;
      return scoped || (pinnedAccount ? pinnedAccount === connectionId : isDefault(connectionId));
    };
    void rootClient.invalidateQueries({ predicate: (query) => matches(query.queryKey, false) });
    void getAccountQueryClient(connectionId).invalidateQueries({
      predicate: (query) => matches(query.queryKey, true),
    });
  }, [connectionId, isDefault, rootClient, valid]);
  const queue = useCallback(() => {
    if (valid() && timer.current === null) timer.current = setTimeout(flush, 75);
  }, [flush, valid]);
  const onMessage = useCallback(
    (event: MessageEvent) => {
      if (!valid() || typeof event.data !== 'string') return;
      let payload: Record<string, unknown> | null;
      try {
        payload = record(JSON.parse(event.data));
      } catch {
        return;
      }
      if (!payload || (payload.connectionId !== undefined && payload.connectionId !== connectionId))
        return;
      if (payload.type === IncomingMessageType.Mail_Get) {
        if (typeof payload.threadId !== 'string' || !payload.threadId) return;
        try {
          const identity = parseThreadIdentity(payload.threadId);
          if (identity.connectionId && identity.connectionId !== connectionId) return;
          pending.current.ids.add(identity.threadId);
        } catch {
          return;
        }
        pending.current.lists = true;
      } else if (payload.type === IncomingMessageType.Mail_List) {
        pending.current.lists = true;
      } else if (payload.type === IncomingMessageType.User_Topics) {
        pending.current.labels = true;
      } else if (payload.type === IncomingMessageType.Do_State) {
        if (
          !isDefault(connectionId) ||
          typeof payload.isSyncing !== 'boolean' ||
          typeof payload.storageSize !== 'number' ||
          typeof payload.shards !== 'number' ||
          !Array.isArray(payload.syncingFolders) ||
          !payload.syncingFolders.every((item) => typeof item === 'string')
        )
          return;
        const counts = Array.isArray(payload.counts)
          ? payload.counts.flatMap((item) => {
              const value = record(item);
              return typeof value?.label === 'string' && typeof value.count === 'number'
                ? [{ label: value.label, count: value.count }]
                : [];
            })
          : [];
        setDoState({
          isSyncing: payload.isSyncing,
          storageSize: payload.storageSize,
          shards: payload.shards,
          syncingFolders: payload.syncingFolders,
          counts,
        });
        return;
      } else return;
      queue();
    },
    [connectionId, isDefault, queue, setDoState, valid],
  );
  const agent = useAgent<unknown>({
    agent: 'ZeroAgent',
    name: connectionId,
    host: import.meta.env.VITE_PUBLIC_BACKEND_URL,
    onMessage,
    onOpen: () => {
      if (!valid()) return;
      pending.current.allThreads = true;
      pending.current.lists = true;
      pending.current.labels = true;
      queue();
    },
    onError: () => console.error('Mail live connection failed.'),
  });
  useEffect(() => {
    mounted.current = true;
    const unregister = register({ ownerId, connectionId, agent });
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      pending.current = { ids: new Set(), lists: false, allThreads: false, labels: false };
      unregister();
    };
  }, [agent, connectionId, ownerId, register]);
  return null;
}
