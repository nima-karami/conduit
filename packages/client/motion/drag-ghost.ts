import { motionAllowed } from './allowed';
import { standIn } from './content';
import { inSteps, play } from './frames';
import { Spring } from './piece';

const GONE_S = 0.16;
const LIFTED = 1.05;
const MOST_TILT = 6;

// It has to be loaded before a drag begins, or the browser shows a picture of its own.
const nothing = typeof Image === 'undefined' ? null : new Image();
if (nothing)
  nothing.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

/**
 * Call it where a drag starts. What is dragged comes off the page and swings after the pointer, in
 * place of the browser's still picture, which stays where nothing may move.
 */
export function liftGhost(
  { dataTransfer, clientX, clientY }: Pick<DragEvent, 'dataTransfer' | 'clientX' | 'clientY'>,
  element: HTMLElement,
): void {
  if (!nothing || !dataTransfer || !motionAllowed()) return;
  dataTransfer.setDragImage(nothing, 0, 0);
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const x = new Spring(0, 160, 21);
  const y = new Spring(0, 160, 19);
  const tilt = new Spring(0, 150, 11);
  const size = new Spring(1, 230, 15);
  size.target = LIFTED;
  let stand: ReturnType<typeof standIn> = null;
  let started = false;
  let gone: number | null = null;

  const listening = new AbortController();
  const on = (type: string, listener: (event: Event) => void) =>
    document.addEventListener(type, listener, {
      capture: true,
      passive: true,
      signal: listening.signal,
    });
  on('dragover', (event) => {
    if (!(event instanceof MouseEvent)) return;
    x.target = event.clientX - clientX;
    y.target = event.clientY - clientY;
  });
  const release = () => {
    gone ??= GONE_S;
    size.target = 0.9;
  };
  // A row that a list has taken away in the meantime gets no `dragend`; the pointer moves again.
  for (const type of ['dragend', 'drop', 'pointermove']) on(type, release);

  play(
    (seconds) => {
      if (!started) {
        // Not while the drag starts: a page that changes then can end it.
        started = true;
        stand = standIn(element, [left, top, right, bottom], new WeakMap());
        if (!stand) return false;
        Object.assign(stand.copy.style, {
          zIndex: 'var(--layer-popover)',
          background: 'var(--raise)',
          border: '1px solid var(--border-2)',
          borderRadius: '14px',
          boxShadow: 'var(--elev-3)',
          transformOrigin: `${clientX - left}px ${clientY - top}px`,
        });
      }
      if (!stand) return false;
      tilt.target = Math.min(MOST_TILT, Math.max(-MOST_TILT, x.velocity * 0.008));
      inSteps(seconds, (part) => {
        for (const spring of [x, y, tilt, size]) spring.step(part);
      });
      const { style } = stand.copy;
      style.transform = `translate(${x.value.toFixed(1)}px,${y.value.toFixed(1)}px) rotate(${tilt.value.toFixed(2)}deg) scale(${size.value.toFixed(3)})`;
      if (gone === null) return true;
      gone -= seconds;
      style.opacity = Math.max(0, gone / GONE_S).toFixed(3);
      return gone > 0;
    },
    () => {
      listening.abort();
      stand?.remove();
    },
  );
}
