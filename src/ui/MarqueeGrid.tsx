import { useCallback, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

type MarqueeTile = {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type MarqueeGridProps = {
  children: ReactNode;
  className?: string;
  /**
   * Called once when a drag ends, with the ids of every descendant marked
   * `data-marquee-id` that the rectangle touched. Selection is additive: the
   * caller decides what to do with the ids.
   */
  onMarquee: (ids: string[]) => void;
  disabled?: boolean;
};

/** Movement before a press turns into a box selection instead of a click. */
const DRAG_THRESHOLD_PX = 5;

/**
 * Rubber-band selection for photo grids. Mouse drags draw a rectangle and
 * report the ids it covers; a press that does not move stays a normal click, so
 * the tiles keep their own click handling. Touch is left alone so the grid can
 * still be scrolled with a finger.
 *
 * Performance: tile bounds are measured once when the drag starts, and the
 * rectangle is moved by writing styles on a ref inside requestAnimationFrame.
 * The old version re-rendered every tile on every pointer move, which made a
 * grid of photos feel like it was stuttering.
 */
export function MarqueeGrid({ children, className, onMarquee, disabled }: MarqueeGridProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const rectRef = useRef<HTMLSpanElement | null>(null);
  const suppressClickRef = useRef(false);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const grid = rootRef.current;
      if (disabled || !grid || event.pointerType !== 'mouse' || event.button !== 0) {
        return;
      }
      // Narrow once for the nested handlers, which TypeScript cannot narrow
      // through the ref read above.
      const surface: HTMLDivElement = grid;
      surface.classList.remove('is-marqueeing');

      const bounds = surface.getBoundingClientRect();
      const originX = bounds.left + surface.scrollLeft;
      const originY = bounds.top + surface.scrollTop;
      const tiles: MarqueeTile[] = Array.from(surface.querySelectorAll<HTMLElement>('[data-marquee-id]'))
        .map((node) => {
          const id = node.dataset.marqueeId;
          if (!id) {
            return null;
          }
          const rect = node.getBoundingClientRect();
          return {
            id,
            left: rect.left - originX,
            top: rect.top - originY,
            right: rect.right - originX,
            bottom: rect.bottom - originY,
          };
        })
        .filter((tile): tile is MarqueeTile => tile !== null);

      const startX = event.clientX - originX;
      const startY = event.clientY - originY;
      let moved = false;
      let frame = 0;
      let ids: string[] = [];

      const paint = (clientX: number, clientY: number) => {
        const currentX = clientX - originX;
        const currentY = clientY - originY;
        const left = Math.min(startX, currentX);
        const top = Math.min(startY, currentY);
        const width = Math.abs(currentX - startX);
        const height = Math.abs(currentY - startY);
        const right = left + width;
        const bottom = top + height;

        const box = rectRef.current;
        if (box) {
          box.style.display = 'block';
          box.style.transform = `translate(${left}px, ${top}px)`;
          box.style.width = `${width}px`;
          box.style.height = `${height}px`;
        }

        ids = tiles
          .filter((tile) => tile.right >= left && tile.left <= right && tile.bottom >= top && tile.top <= bottom)
          .map((tile) => tile.id);
      };

      const hideBox = () => {
        if (rectRef.current) {
          rectRef.current.style.display = 'none';
        }
      };

      const finish = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
        surface.classList.remove('is-marqueeing');
        hideBox();
        if (moved) {
          suppressClickRef.current = true;
          const collected = ids;
          ids = [];
          if (collected.length) {
            onMarquee(collected);
          }
        }
      };

      function handleMove(moveEvent: PointerEvent) {
        if (moveEvent.pointerId !== event.pointerId) {
          return;
        }
        const distance = Math.hypot(moveEvent.clientX - event.clientX, moveEvent.clientY - event.clientY);
        if (!moved && distance < DRAG_THRESHOLD_PX) {
          return;
        }
        if (!moved) {
          moved = true;
          surface.classList.add('is-marqueeing');
        }
        const { clientX, clientY } = moveEvent;
        if (frame) {
          return;
        }
        frame = requestAnimationFrame(() => {
          frame = 0;
          paint(clientX, clientY);
        });
      }

      // A click right after a drag belongs to the box selection, not the tile.
      suppressClickRef.current = false;
      paint(event.clientX, event.clientY);
      hideBox();

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [disabled, onMarquee],
  );

  return (
    <div
      ref={rootRef}
      className={['marquee-grid', className ?? ''].filter(Boolean).join(' ')}
      onPointerDown={handlePointerDown}
      // Dragging a thumbnail would start a native image drag, which cancels the
      // pointer and silently kills an in-progress box selection.
      onDragStart={(event) => event.preventDefault()}
      onClickCapture={(event) => {
        if (!suppressClickRef.current) {
          return;
        }
        suppressClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
      <span ref={rectRef} className="marquee-rect" aria-hidden="true" style={{ display: 'none' }} />
    </div>
  );
}
