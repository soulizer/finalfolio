import { ReactNode, useEffect, useRef, useState } from 'react';

/**
 * A small dropdown menu with the behaviour users expect: it aligns to the
 * trigger, closes when the pointer lands anywhere else (or Escape is pressed),
 * and every item in the panel closes it after a selection.
 *
 * Native <details> was the wrong primitive here: it only closes on its own
 * summary and never reacts to outside clicks.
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

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className={`menu-button ${className}`.trim()} ref={rootRef}>
      <button
        type="button"
        className="button button--ghost button--small menu-button__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((current) => !current)}
      >
        {trigger}
      </button>
      {open ? (
        <div
          className={`menu-button__panel menu-button__panel--${align}`}
          role="menu"
          aria-label={label}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
