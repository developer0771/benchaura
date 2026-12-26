'use client';
import { useEffect, useRef, useState } from 'react';

export function useRoomMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    const items = Array.from(menu.current?.querySelectorAll('button') ?? []);
    items[0]?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !menu.current?.contains(target)) setOpen(false);
    }
    function navigate(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0) return;
      const destinations: Record<string, number> = {
        Home: 0, End: items.length - 1,
        ArrowUp: i - 1, ArrowLeft: i - 1, ArrowDown: i + 1, ArrowRight: i + 1,
      };
      const next = destinations[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      items[(next + items.length) % items.length].focus();
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', navigate);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', navigate);
    };
  }, [open]);

  return { trigger, menu, open, close, toggle: () => setOpen(value => !value) };
}
