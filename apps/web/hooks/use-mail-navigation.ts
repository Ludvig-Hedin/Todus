import { useReplyNavigation } from '@/providers/reply-navigation-provider';
import { useOptimisticActions } from './use-optimistic-actions';
import { useCallback, useEffect, useRef } from 'react';
import { useMail } from '@/components/mail/use-mail';
import { useSettings } from '@/hooks/use-settings';
import { useHotkeys } from 'react-hotkeys-hook';
import { atom, useAtom } from 'jotai';
import { useQueryState } from 'nuqs';

export const focusedIndexAtom = atom<number | null>(null);
export const mailNavigationCommandAtom = atom<null | 'next' | 'previous'>(null);

type NavItem = { id: string; hasUnread?: boolean; unread?: boolean };
export interface UseMailNavigationProps {
  items: NavItem[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  onNavigate: (threadId: string | null) => void;
}

export function useMailNavigation({ items, containerRef, onNavigate }: UseMailNavigationProps) {
  const { requestNavigation } = useReplyNavigation();
  const [, setMail] = useMail();
  const [focusedIndex, setFocusedIndex] = useAtom(focusedIndexAtom);
  const [command, setCommand] = useAtom(mailNavigationCommandAtom);
  const { optimisticMarkAsRead } = useOptimisticActions();
  const { data: settingsData } = useSettings();
  const autoRead = settingsData?.settings?.autoRead ?? true;
  const itemsRef = useRef<NavItem[]>(items);
  itemsRef.current = items;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const [isCommandPaletteOpen] = useQueryState('isCommandPaletteOpen');

  const hoveredMailRef = useRef<string | null>(null);
  const keyboardActiveRef = useRef(false);
  const resetNavigation = useCallback(() => {
    void requestNavigation(() => {
      setFocusedIndex(null);
      onNavigateRef.current(null);
      keyboardActiveRef.current = false;
    });
  }, [requestNavigation, setFocusedIndex]);

  const getThreadElement = useCallback(
    (index: number | null) => {
      if (index === null || !containerRef.current) return null;
      return containerRef.current.querySelector(
        `[data-thread-id="${itemsRef.current[index]?.id}"]`,
      ) as HTMLElement | null;
    },
    [containerRef],
  );

  const scrollIntoView = useCallback(
    (index: number, behavior: ScrollBehavior = 'smooth') => {
      const threadElement = getThreadElement(index);
      if (!threadElement || !containerRef.current) return;

      const container = containerRef.current;
      const containerRect = container.getBoundingClientRect();
      const threadRect = threadElement.getBoundingClientRect();

      if (threadRect.top < containerRect.top || threadRect.bottom > containerRect.bottom) {
        threadElement.scrollIntoView({
          block: 'nearest',
          behavior,
        });
      }
    },
    [containerRef, getThreadElement],
  );

  const navigateToThread = useCallback(
    (index: number, behavior: ScrollBehavior = 'smooth') => {
      const targetId = itemsRef.current[index]?.id;
      if (!targetId) return;
      void requestNavigation(() => {
        // The list can change while Gmail saves the current reply.
        const currentIndex = itemsRef.current.findIndex((item) => item.id === targetId);
        const message = itemsRef.current[currentIndex];
        if (!message) return;
        onNavigateRef.current(targetId);
        setFocusedIndex(currentIndex);
        keyboardActiveRef.current = true;
        scrollIntoView(currentIndex, behavior);
        const isUnread = message.hasUnread !== false && message.unread !== false;
        if (autoRead && isUnread) optimisticMarkAsRead([targetId], true);
        setMail((prev) => ({ ...prev, bulkSelected: [] }));
      });
    },
    [requestNavigation, setFocusedIndex, scrollIntoView, autoRead, optimisticMarkAsRead, setMail],
  );

  const navigateNext = useCallback(() => {
    if (!itemsRef.current.length) return resetNavigation();
    const nextIndex =
      focusedIndex === null
        ? 0
        : focusedIndex < itemsRef.current.length - 1
          ? focusedIndex + 1
          : Math.max(0, focusedIndex - 1);
    navigateToThread(nextIndex, 'auto');
  }, [focusedIndex, navigateToThread, resetNavigation]);

  useEffect(() => {
    if (command === 'next') {
      setCommand(null);
      navigateNext();
    }
  }, [command, navigateNext, setCommand]);

  const moveFocus = useCallback(
    (direction: 'up' | 'down') => {
      const hoveredIndex = itemsRef.current.findIndex((item) => item.id === hoveredMailRef.current);
      const nextIndex =
        focusedIndex === null
          ? hoveredIndex >= 0
            ? hoveredIndex
            : direction === 'up'
              ? itemsRef.current.length - 1
              : 0
          : direction === 'up'
            ? Math.max(0, focusedIndex - 1)
            : Math.min(itemsRef.current.length - 1, focusedIndex + 1);
      if (nextIndex === focusedIndex && focusedIndex !== null) return;
      navigateToThread(nextIndex);
    },
    [focusedIndex, navigateToThread],
  );

  const handleArrowUp = useCallback(() => {
    moveFocus('up');
  }, [moveFocus]);

  const handleArrowDown = useCallback(() => {
    moveFocus('down');
  }, [moveFocus]);

  const handleEnter = useCallback(() => {
    if (focusedIndex !== null) navigateToThread(focusedIndex);
  }, [focusedIndex, navigateToThread]);

  const handleEscape = resetNavigation;

  useHotkeys('ArrowUp', handleArrowUp, { preventDefault: true, enabled: !isCommandPaletteOpen });
  useHotkeys('ArrowDown', handleArrowDown, {
    preventDefault: true,
    enabled: !isCommandPaletteOpen,
  });
  useHotkeys('j', handleArrowDown, { enabled: !isCommandPaletteOpen });
  useHotkeys('k', handleArrowUp, { enabled: !isCommandPaletteOpen });
  useHotkeys('Enter', handleEnter, { preventDefault: true, enabled: !isCommandPaletteOpen });
  useHotkeys('Escape', handleEscape, { preventDefault: true, enabled: !isCommandPaletteOpen });

  const handleMouseEnter = useCallback((threadId: string) => {
    hoveredMailRef.current = threadId;

    keyboardActiveRef.current = false;
  }, []);

  useEffect(() => {
    if (isCommandPaletteOpen) {
      keyboardActiveRef.current = false;
    }
  }, [isCommandPaletteOpen]);

  return {
    focusedIndex,
    handleMouseEnter,
    keyboardActive: keyboardActiveRef.current,
    resetNavigation,
  };
}
