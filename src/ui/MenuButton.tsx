import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';

/**
 * A small dropdown menu with the behaviour users expect:
 * - closes on outside pointer events, Escape, or after choosing an item;
 * - aligns to the trigger;
 * - moves focus into the menu and supports Arrow/Home/End navigation, so a
 *   keyboard user never has to Tab through hidden buttons.
 *
 * Native <details> was the wrong primitive: it only closes on its own summary.
 */
export function MenuButton({
  label,
  trigger,
  children,
  align = 'end',
  className = '',
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  align?: 'start' | 'end';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useRef(`menu-${Math.random().toString(36).slice(2, 9)}`);

  const items = () =>
    Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    // Move focus into the first action once the panel is mounted.
    const frame = window.requestAnimationFrame(() => items()[0]?.focus());
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.cancelAnimationFrame(frame);
    };
  }, [open]);

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    if (!list.length) {
      return;
    }
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list[(index + 1 + list.length) % list.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      list[(index - 1 + list.length) % list.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      list[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      list[list.length - 1].focus();
    } else if (event.key === 'Tab') {
      // A menu is not part of the page tab order; leave it and restore focus.
      setOpen(false);
    }
  };

  return (
    <div className={`menu-button ${className}`.trim()} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="button button--ghost button--small menu-button__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId.current : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId.current}
          className={`menu-button__panel menu-button__panel--${align}`}
          role="menu"
          aria-label={label}
          onClick={() => setOpen(false)}
          onKeyDown={handlePanelKeyDown}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
