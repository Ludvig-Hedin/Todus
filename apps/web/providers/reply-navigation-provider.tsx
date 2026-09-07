import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useSession } from '@/lib/auth-client';

export interface ReplyNavigationGuard {
  ownerId: string;
  sessionId: string;
  save: () => Promise<boolean>;
  release: () => void;
  focus: () => void;
  hasPendingChanges: () => boolean;
}

interface ReplyNavigationContextValue {
  isReplyOpen: boolean;
  register: (guard: ReplyNavigationGuard) => () => void;
  requestNavigation: (action: () => unknown) => Promise<boolean>;
  cancelPending: () => void;
}

const ReplyNavigationContext = createContext<ReplyNavigationContextValue | null>(null);

export function ReplyNavigationProvider({ children }: { children: ReactNode }) {
  const { data: session, isPending } = useSession();
  const ownerRef = useRef<string | null>(session?.user.id ?? null);
  const guardRef = useRef<ReplyNavigationGuard | null>(null);
  const [registeredGuard, setRegisteredGuard] = useState<ReplyNavigationGuard | null>(null);
  const generation = useRef(0);
  const saving = useRef<{ guard: ReplyNavigationGuard; promise: Promise<boolean> } | null>(null);
  const owner = session?.user.id ?? null;
  if (!isPending && ownerRef.current !== owner) {
    ownerRef.current = owner;
    guardRef.current = null;
    setRegisteredGuard(null);
    saving.current = null;
    generation.current += 1;
  }

  const cancelPending = useCallback(() => {
    generation.current += 1;
  }, []);
  const register = useCallback((guard: ReplyNavigationGuard) => {
    if (guard.ownerId !== ownerRef.current) return () => {};
    guardRef.current = guard;
    setRegisteredGuard(guard);
    return () => {
      if (guardRef.current === guard) guardRef.current = null;
      setRegisteredGuard((current) => (current === guard ? null : current));
    };
  }, []);
  const requestNavigation = useCallback(async (action: () => unknown) => {
    const request = ++generation.current;
    const ownerAtStart = ownerRef.current;
    const guard = guardRef.current;
    if (guard && guard.ownerId === ownerAtStart) {
      if (!saving.current || saving.current.guard !== guard) {
        const promise = guard.save().catch(() => false);
        saving.current = { guard, promise };
        void promise.finally(() => {
          if (saving.current?.promise === promise) saving.current = null;
        });
      }
      const saved = await saving.current.promise;
      if (request !== generation.current || ownerAtStart !== ownerRef.current) return false;
      if (!saved || guard.hasPendingChanges()) {
        guard.focus();
        return false;
      }
      if (guardRef.current !== guard) return false;
      guardRef.current = null;
      setRegisteredGuard((current) => (current === guard ? null : current));
      guard.release();
    }
    if (request !== generation.current || ownerAtStart !== ownerRef.current) return false;
    await action();
    return true;
  }, []);

  return (
    <ReplyNavigationContext.Provider
      value={{
        isReplyOpen:
          !!registeredGuard &&
          registeredGuard.ownerId === ownerRef.current &&
          guardRef.current === registeredGuard,
        register,
        requestNavigation,
        cancelPending,
      }}
    >
      {children}
    </ReplyNavigationContext.Provider>
  );
}

export function useReplyNavigation() {
  const value = useContext(ReplyNavigationContext);
  if (!value) throw new Error('Reply navigation requires ReplyNavigationProvider.');
  return value;
}
